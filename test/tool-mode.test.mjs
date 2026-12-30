import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

function captureTool() {
  let captured
  apply({
    tools: {
      register(tool) {
        captured = tool
        return () => {}
      },
    },
    effect() {},
  })
  return captured
}

test('DSH conversion tool requires the user to choose a parsing mode', async () => {
  const tool = captureTool()
  assert.deepEqual([...tool.parameters.required].sort(), ['file_path', 'mode'])
  assert.equal(tool.isConcurrencySafe({ file_path: 'book.pdf' }), false)
  assert.equal(tool.isConcurrencySafe({ file_path: 'book.pdf', mode: 'lightweight' }), true)
  assert.equal(tool.isConcurrencySafe({ file_path: 'book.pdf', mode: 'precision' }), true)
  assert.equal(tool.isConcurrencySafe({ file_path: 'book.pdf', mode: 'auto' }), true)
  await assert.rejects(tool.execute({ file_path: 'book.pdf' }), /mode is required/)
})

test('mode guidance explains conditional prompting and remembered choices', () => {
  const tool = captureTool()
  const description = tool.parameters.properties.mode.description
  assert.match(description, /Do not call this tool until the user has chosen/)
  assert.match(description, /If both modes are feasible, ask/)
  assert.match(description, /If only one is feasible/)
  assert.match(description, /reuse that choice without asking again/)
  assert.match(description, /explicitly says "auto"/)
  assert.match(description, /200 pages per file/)
  assert.match(description, /MINERU_API_KEY/)
})
