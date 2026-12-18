import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { TOOLS, callTool, extraTools, type AgentOperations, type ToolSpec } from '@ajit/runtime';
import { INSTRUCTIONS, harnessGuide } from './guide.ts';

// One agent's operations as an MCP server. The agent is fixed when the server
// is made: nothing a harness sends can name another.

/** The one tool this binding adds: an agent here was given no prompt to read its capabilities in. */
export const LIST_TOOL: ToolSpec = {
	name: 'list_capabilities',
	description:
		'What a-jit is, how to write programs and views for it, and every capability you can use, with its schema and how to call it. Call it before any other tool here, once in a conversation, and again if a capability seems to be missing.',
	parameters: { type: 'object', properties: {} },
};

/** How often a call that is still going says so. A harness may give up on one that is silent. */
const STILL_GOING_MS = 5_000;

/** An MCP server for the agent `operations` is for. Connect it to a transport to start it. */
export function mcpServer(operations: AgentOperations): Server {
	const server = new Server({ name: 'a-jit', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });

	// Asked for each time: a rule the user set meanwhile changes what is offered.
	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: [LIST_TOOL, ...TOOLS, ...extraTools(operations.extras)].map(asMcpTool),
	}));

	server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
		const { name, arguments: args = {}, _meta } = request.params;
		if (name === LIST_TOOL.name) {
			return textResult(harnessGuide(operations));
		}
		const progressToken = _meta?.progressToken;
		let ticks = 0;
		// A run can wait on the user's answer for as long as they take.
		const stillGoing =
			progressToken === undefined
				? undefined
				: setInterval(() => {
						extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: ++ticks, message: 'Still going: it may be waiting for the user on a-jit\'s page.' } }).catch(() => {});
					}, STILL_GOING_MS);
		try {
			const result = await callTool(operations, name, args);
			return textResult(JSON.stringify(result), isError(result));
		} finally {
			clearInterval(stillGoing);
		}
	});
	return server;
}

function asMcpTool({ name, description, parameters }: ToolSpec): Tool {
	return { name, description, inputSchema: parameters as Tool['inputSchema'] };
}

function textResult(text: string, failed = false): CallToolResult {
	return { content: [{ type: 'text', text }], isError: failed };
}

/** `callTool` words what went wrong as `{ error }`. */
function isError(result: unknown): boolean {
	return typeof result === 'object' && result !== null && 'error' in result;
}
