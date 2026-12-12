module.exports = ({ Yml }) => class ReleaseWorkflow extends Yml {
  prepare (workflow) {
    const releaseCheck = 'needs.release.outputs.check-id'
    const check = `needs.update.outputs.check-id || ${releaseCheck}`
    const expression = value => `\${{ ${value} }}`

    workflow.setIn(['concurrency'], {
      group: expression('github.workflow') + '-' + expression('github.ref'),
      'cancel-in-progress': false,
    })
    workflow.setIn(['jobs', 'ci', 'with', 'ref'], expression('needs.update.outputs.sha'))

    const concludeCheck = job => workflow.getIn(['jobs', job, 'steps']).items
      .find(step => step.get('name') === 'Conclude Check')

    concludeCheck('update').set('if', releaseCheck)
    const conclusion = concludeCheck('post-ci')
    conclusion.set('if', check)
    conclusion.setIn(['with', 'check_id'], expression(check))
    workflow.addIn(['jobs', 'post-ci', 'steps'], {
      name: 'Report Missing Release Check',
      if: expression(`!(${check})`),
      run: "echo '::error::No Release check ID was produced by either release job'\nexit 1\n",
    })

    return super.prepare(workflow)
  }
}
