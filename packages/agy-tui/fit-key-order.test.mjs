import { expect, test } from "bun:test"
import { chatKey, fitOf, parkedPrefixMatches } from "./index.mjs"
import { mcpToolsOf } from "./tools.mjs"

// plugins#3041: the same tools, once as the client wrote them and once with
// every object's keys sorted, as magpie re-encodes a body when it lowers a
// group member's reply limit.
const asSent = {
  tools: [{
    type: "function",
    function: {
      name: "bash",
      description: "Run a command",
      parameters: { type: "object", required: ["command"], properties: { command: { type: "string", description: "The command" } } },
    },
  }],
}
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v

test("fitOf gives the same fit to the same tools whatever order their keys came in", () => {
  const a = fitOf("gemini-4-neon-medium", mcpToolsOf(asSent))
  const b = fitOf("gemini-4-neon-medium", mcpToolsOf(sorted(asSent)))
  expect(b).toBe(a)
})

test("fitOf still tells apart another model, another tool, a changed schema and another tool order", () => {
  const base = mcpToolsOf(asSent)
  const fit = fitOf("gemini-4-neon-medium", base)
  const other = { tools: [...asSent.tools, { type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }] }
  const changed = structuredClone(asSent)
  changed.tools[0].function.parameters.properties.command.description = "The shell command"
  const two = mcpToolsOf(other)
  expect(fitOf("gemini-4-neon-low", base)).not.toBe(fit)
  expect(fitOf("gemini-4-neon-medium", two)).not.toBe(fit)
  expect(fitOf("gemini-4-neon-medium", mcpToolsOf(changed))).not.toBe(fit)
  expect(fitOf("gemini-4-neon-medium", [...two].reverse())).not.toBe(fitOf("gemini-4-neon-medium", two))
  // a key order change doesn't hide a real change either
  expect(fitOf("gemini-4-neon-medium", mcpToolsOf(sorted(changed)))).not.toBe(fit)
})

test("fitOf keeps an array's order inside a schema apart", () => {
  const one = { tools: [{ type: "function", function: { name: "f", parameters: { type: "object", required: ["a", "b"], properties: { a: { type: "string" }, b: { type: "string" } } } } }] }
  const two = structuredClone(one)
  two.tools[0].function.parameters.required = ["b", "a"]
  expect(fitOf("m", mcpToolsOf(two))).not.toBe(fitOf("m", mcpToolsOf(one)))
})

test("chatKey and parkedPrefixMatches match image parts and tool args regardless of JSON key order", () => {
  const waitingMessages = [
    { role: "system", content: "be helpful" },
    {
      role: "user",
      content: [
        { type: "text", text: "inspect screenshot" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA", detail: "high" } },
      ],
    },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "a.ts", limit: 10 }) } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "ok" },
  ]
  const continuation = [
    ...sorted(waitingMessages),
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call_2", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "ls" }) } }],
    },
    { role: "tool", tool_call_id: "call_2", content: "done" },
  ]
  // Also flip key order inside serialized tool_calls[].function.arguments
  continuation[2].tool_calls[0].function.arguments = JSON.stringify({ limit: 10, path: "a.ts" })

  expect(chatKey(sorted(waitingMessages))).toBe(chatKey(waitingMessages))
  expect(parkedPrefixMatches(waitingMessages, continuation, [], 4)).toBe(true)

  // Real image change still mismatches
  const changedImg = structuredClone(continuation)
  changedImg[1].content[1].image_url.url = "data:image/png;base64,BBBB"
  expect(parkedPrefixMatches(waitingMessages, changedImg, [], 4)).toBe(false)
})

test("fitOf matches across key orders for schemas that generate hint descriptions (oneOf, additionalProperties, patternProperties, object enum/const)", () => {
  const complex = {
    tools: [
      {
        type: "function",
        function: {
          name: "union_tool",
          description: "Union test",
          parameters: {
            type: "object",
            properties: {
              arg: {
                oneOf: [
                  { type: "object", required: ["z"], properties: { z: { type: "string" }, a: { type: "number" } } },
                  { type: "object", required: ["b"], properties: { b: { type: "boolean" } } },
                ],
              },
              extra: {
                type: "object",
                additionalProperties: {
                  type: "object",
                  properties: { z: { type: "string" }, a: { type: "number" } },
                },
              },
              pats: {
                type: "object",
                patternProperties: {
                  "^z_": { type: "string" },
                  "^a_": { type: "number" },
                  "(?=z_bad)": { type: "string" },
                  "(?=a_bad)": { type: "number" },
                },
              },
              objEnum: {
                enum: [{ z: 1, a: 2 }, { y: 3, b: 4 }],
              },
              objConst: {
                const: { z: 1, a: 2 },
              },
            },
          },
        },
      },
    ],
  }
  const a = mcpToolsOf(complex)
  const b = mcpToolsOf(sorted(complex))
  expect(fitOf("gemini-4-neon-medium", b)).toBe(fitOf("gemini-4-neon-medium", a))
  // Emitted schema preserves original key order for agy while hints stay canonical
  expect(Object.keys(a[0].inputSchema.properties)).toEqual(["arg", "extra", "pats", "objEnum", "objConst"])
})
