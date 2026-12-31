const express = require('express');
const multer = require('multer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const ffmpeg = require('ffmpeg-static');
const ffprobe = require('ffprobe-static').path;
const { fal } = require('@fal-ai/client');

const run = promisify(execFile);
const { FAL_KEY, LIMITE_DIARIO = 3, PORT = 3000 } = process.env;
if (!FAL_KEY) {
  console.error('Defina a variável FAL_KEY.');
  process.exit(1);
}
fal.config({ credentials: FAL_KEY });

const MODELO = 'fal-ai/kling-video/v2.6/pro/motion-control'; // 1080p
const jobs = new Map();
let dia = '';
let usados = 0;
const app = express();
const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 95 * 1024 * 1024 } });
app.use(express.static(path.join(__dirname, 'public')));

async function duracao(arquivo) {
  const { stdout } = await run(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', arquivo,
  ]);
  return parseFloat(stdout);
}

async function enviar(arquivo, tipo) {
  const dados = await fs.promises.readFile(arquivo);
  return fal.storage.upload(new Blob([dados], { type: tipo }));
}

async function processar(job, foto, video, pasta) {
  const total = await duracao(video.path);
  if (!(total >= 3 && total <= 60.5)) throw new Error('O vídeo precisa ter de 3 a 60 segundos.');

  // A IA aceita até 30 s por vez: vídeos maiores são divididos em 2 partes
  const partes = total > 30 ? 2 : 1;
  const tamanho = Math.min(total, 60) / partes;
  const imagem = await enviar(foto.path, foto.mimetype);
  const saidas = [];

  for (let i = 0; i < partes; i++) {
    job.etapa = `Gerando parte ${i + 1} de ${partes}...`;
    const trecho = path.join(pasta, `ref${i}.mp4`);
    await run(ffmpeg, [
      '-y', '-ss', String(i * tamanho), '-i', video.path, '-t', String(Math.min(tamanho, 29.9)),
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264', '-crf', '20', '-c:a', 'aac', trecho,
    ]);
    const { data } = await fal.subscribe(MODELO, {
      input: {
        image_url: imagem,
        video_url: await enviar(trecho, 'video/mp4'),
        character_orientation: 'video',
        keep_original_sound: true,
      },
    });
    const resposta = await fetch(data.video.url);
    if (!resposta.ok) throw new Error('Falha ao baixar o resultado.');
    const saida = path.join(pasta, `out${i}.mp4`);
    await fs.promises.writeFile(saida, Buffer.from(await resposta.arrayBuffer()));
    saidas.push(saida);
  }

  if (saidas.length === 1) return saidas[0];
  job.etapa = 'Juntando as partes...';
  const lista = path.join(pasta, 'lista.txt');
  await fs.promises.writeFile(lista, saidas.map((s) => `file '${s}'`).join('\n'));
  const final = path.join(pasta, 'final.mp4');
  await run(ffmpeg, [
    '-y', '-f', 'concat', '-safe', '0', '-i', lista,
    '-c:v', 'libx264', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart', final,
  ]);
  return final;
}

app.post(
  '/gerar',
  upload.fields([{ name: 'foto', maxCount: 1 }, { name: 'video', maxCount: 1 }]),
  async (req, res) => {
    const foto = req.files?.foto?.[0];
    const video = req.files?.video?.[0];
    const limpar = () => [foto, video].forEach((f) => f && fs.rm(f.path, () => {}));

    if (!foto || !video) {
      limpar();
      return res.status(400).json({ erro: 'Envie a foto e o vídeo.' });
    }

    // Trava de gasto: limite de vídeos por dia, somando todos os visitantes
    const hoje = new Date().toDateString();
    if (hoje !== dia) { dia = hoje; usados = 0; }
    if (usados >= Number(LIMITE_DIARIO)) {
      limpar();
      return res.status(429).json({ erro: 'Limite diário atingido. Tente amanhã.' });
    }
    usados++;

    const id = crypto.randomUUID();
    const job = { etapa: 'Preparando...' };
    jobs.set(id, job);
    res.json({ id });

    const pasta = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mc-'));
    try {
      job.arquivo = await processar(job, foto, video, pasta);
      job.etapa = 'Pronto!';
    } catch (e) {
      console.error(e);
      const detalhe = e.body?.detail;
      job.erro = [e.status, detalhe ? JSON.stringify(detalhe) : e.message].filter(Boolean).join(' - ').slice(0, 300);
    } finally {
      limpar();
      setTimeout(() => {
        jobs.delete(id);
        fs.rm(pasta, { recursive: true, force: true }, () => {});
      }, 60 * 60 * 1000);
    }
  }
);

app.get('/status/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ erro: 'Pedido não encontrado.' });
  res.json({ etapa: job.etapa, erro: job.erro, pronto: Boolean(job.arquivo) });
});

app.get('/video/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job?.arquivo) return res.sendStatus(404);
  if (req.query.baixar) return res.download(job.arquivo, 'motion-control.mp4');
  res.sendFile(job.arquivo);
});

app.use((err, req, res, next) => res.status(400).json({ erro: 'Arquivo inválido ou maior que 95 MB.' }));

app.listen(PORT, () => console.log(`Site no ar na porta ${PORT}`));
