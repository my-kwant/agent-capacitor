// Placeholder for the integration each capability still needs. The schemas,
// labels and projections are real, so the catalog, the selection eval and
// program typechecks work before any of these is wired.

export function notWired(integration: string): never {
	throw new Error(`Not wired yet: ${integration}`);
}
