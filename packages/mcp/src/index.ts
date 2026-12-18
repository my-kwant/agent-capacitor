// An agent's operations over MCP, for a harness somewhere else.

export { INSTRUCTIONS, harnessGuide } from './guide.ts';
export { LIST_TOOL, mcpServer } from './server.ts';
export { listenForHarnesses, socketPath, type Admission, type HarnessEndpoint } from './socket.ts';

/** The program a harness starts, which carries its stdin and stdout to a-jit's socket. Plain JavaScript: Node runs it as it is. */
export const BRIDGE = new URL('../bin/ajit-mcp.mjs', import.meta.url);
