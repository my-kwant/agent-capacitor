// Plain-words fixes for type errors models often make.

const HINTS: { pattern: RegExp; onlyInViews?: boolean; hint: string }[] = [
	{
		pattern: /to parameter of type '(undefined|Record<string, never>)'|to type 'never'/,
		hint: 'That capability takes no input: call it with no argument, e.g. telemetry().',
	},
	{
		pattern: /Cannot find module 'caps\//,
		hint: "You can only import the capabilities listed in your prompt, as 'caps/<group>/<name>'.",
	},
	{
		pattern: /"a-jit"' has no exported member '(call|values|capability)'/,
		hint: "Capabilities are functions: import one and call it, e.g. const quote = await finnhubQuote({ symbol }). A program's default export is a plain function.",
	},
	{
		pattern: /does not exist on type 'Value'|possibly 'undefined'/,
		onlyInViews: true,
		hint: 'latest is undefined until the first value arrives: check it first, e.g. if (!latest) return <div>loading…</div>.',
	},
	{
		pattern: /Cannot find module '(?!caps\/)/,
		onlyInViews: true,
		hint: 'Views can import only "react".',
	},
	{
		pattern: /'"it gives nothing"' does not satisfy/,
		hint: 'That gives nothing, so a view has nothing to show. Run it with run_program instead.',
	},
	{
		pattern: /is not assignable to type 'ZodType/,
		hint: "Schemas must be zod; reuse a capability's with x.output.",
	},
];

export function withHints(errors: string): string {
	const isInView = /view\./.test(errors);
	const lines = [errors];
	for (const { pattern, onlyInViews, hint } of HINTS) {
		if (onlyInViews && !isInView) {
			continue;
		}
		if (pattern.test(errors)) {
			lines.push(`Hint: ${hint}`);
		}
	}
	return lines.join('\n');
}
