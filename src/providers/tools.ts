// Ledung's session tools as plain definitions (issue #578): a name, a description, a zod schema of the arguments and a
// handler. Each provider registers the same list its own way: Claude Code as an in-process MCP server
// (src/providers/claude.ts), another agent through its own tool channel (Codex's dynamicTools, card 2 of #56). The
// shape is the Agent SDK's tool definition without its extras, so the Claude tool list is the same as before.
import type { z } from 'zod';

/** A tool's arguments: a zod object's fields. */
export type ToolShape = z.ZodRawShape;

/** The arguments a handler gets: each field's parsed value, as the Agent SDK infers them. */
export type ToolArgs<S extends ToolShape> = { [K in keyof S]: S[K] extends { _output: infer O } ? O : never } & {};

/** A tool's answer, in MCP's form: text for the model, isError when the call failed. */
export interface ToolResult {
  // An image only from browser_screenshot (issue #749): a PNG, base64, as MCP carries it.
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
}

export interface LedungTool<S extends ToolShape = ToolShape> {
  name: string;
  description: string;
  inputSchema: S;
  // A method, so a tool with its own arguments still fits a list of tools of any arguments.
  handler(args: ToolArgs<S>, extra: unknown): Promise<ToolResult>;
}

/** The tools a session gets, with the server name their full names start with and the instructions that go with them. */
export interface LedungToolSet {
  name: string;
  instructions: string;
  tools: LedungTool[];
}

/** One tool definition; the same arguments as the Agent SDK's tool(), so a definition reads as it did. */
export function tool<S extends ToolShape>(name: string, description: string, inputSchema: S, handler: (args: ToolArgs<S>, extra: unknown) => Promise<ToolResult>): LedungTool<S> {
  return { name, description, inputSchema, handler };
}
