/** Emit explicit branches and retain the recovery rules of bundled dependencies. */
import { readFile, writeFile } from 'node:fs/promises'
import ts from 'typescript'

function containsChoice(node) {
  if (ts.isConditionalExpression(node)) return true
  if (ts.isFunctionLike(node)) return false
  return ts.forEachChild(node, containsChoice)
}

function recovery(clause, source) {
  const body = clause.parent.tryBlock.getText(source)
  if (body.includes('._zod.run(')) {
    const next = clause.parent.parent.statements?.find(statement => statement.getStart() > clause.end)
    if (next && /^return validateAsync\d*\(/.test(next.getText())) return 'catch (syncError) { ' + next.getText() + ' }'
  }
  let reason
  if (body.includes('payload.value = ')) reason = 'Keep the original value so schema validation reports the conversion failure.'
  if (body.includes('isRecursiveSchema(')) reason = 'Keep the conservative recursive flag and refuse compilation.'
  if (body.includes('JSON.parse(')) reason = 'Leave text unset so the partial input stays undecoded.'
  if (!reason || clause.parent.tryBlock.statements.length !== 1) throw new Error('Unknown bundle recovery path: ' + body.slice(0, 80))
  return 'catch (error) { /* ' + reason + ' */ }'
}

/**
 * Expand nested choices in emitted JavaScript without evaluating inactive branches.
 * @param {string} file - built program before its bytes and digest are recorded.
 */
export async function finalizeBundle(file) {
  let code = await readFile(file, 'utf8')
  for (;;) {
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    if (source.parseDiagnostics.length) throw new Error('Invalid JavaScript in ' + file)
    const edits = []
    function visit(node) {
      if (ts.isConditionalExpression(node) && ts.forEachChild(node, containsChoice)) {
        const indent = code.slice(code.lastIndexOf('\n', node.getStart()) + 1, node.getStart()).match(/^\s*/)[0]
        const text = node.getText()
        if (/\b(?:await|yield)\b/.test(text)) throw new Error('Expand asynchronous branches in the source before bundling ' + file)
        const branch = '(() => {\n' + indent + '  if (' + node.condition.getText() + ') return ' + node.whenTrue.getText()
          + ';\n' + indent + '  return ' + node.whenFalse.getText() + ';\n' + indent + '})()'
        edits.push([node.getStart(), node.end, branch])
        return
      }
      if (ts.isCatchClause(node) && node.block.statements.length === 0 && !node.getText().includes('/*')) {
        edits.push([node.getStart(), node.end, recovery(node, source)])
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (!edits.length) break
    for (const [start, end, replacement] of edits.reverse()) code = code.slice(0, start) + replacement + code.slice(end)
  }
  await writeFile(file, code)
}
