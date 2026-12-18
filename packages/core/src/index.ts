// What the rest of a-jit may use. Each folder's README.md explains its group.

export * from './capability/define.ts';
export * from './capability/target.ts';
export { NOTIFY } from './capability/built-ins.ts';
export type { Notification } from './capability/built-in/notify.ts';
export { grantableGroups, isBuiltIn, loadCaps, type CatalogueEntry, type Schemas } from './capability/catalogue.ts';
export { invoke } from './capability/invoke.ts';
export { zodSource } from './capability/zod-source.ts';

export * from './policy/containment.ts';
export * from './policy/decide.ts';
export * from './policy/declassify.ts';
export * from './policy/grants.ts';
export * from './policy/principal.ts';
export * from './policy/rule.ts';
export * from './policy/labels.ts';

export { PROGRAM_NAME, importRefusal, type ImportRule } from './programs/imports.ts';
export type { ProgramRecord, Programs } from './programs/programs.ts';
export type { Shape } from './programs/sandbox/quickjs.ts';
export type { CheckResult } from './programs/typecheck.ts';
export type { ViewImports } from './programs/view-check.ts';
export type { Dirs } from './programs/workspace.ts';

export { Agents, type Agent, type ModelLocation } from './agents/agents.ts';
export type { Conversation } from './agents/conversation.ts';
export { memoryStore, type AgentRecord, type Store, type SubjectRules, type Table } from './agents/store.ts';
export { sqliteStore, type SqliteStore } from './agents/sqlite-store.ts';

export * from './runs/collect.ts';
export * from './runs/declassify.ts';
export * from './runs/deliver.ts';
export * from './runs/gate.ts';
export { readableInstead } from './runs/instead.ts';
export * from './runs/conversation-receiver.ts';
export * from './runs/invoker.ts';
export * from './runs/receiver.ts';
export { Run } from './runs/run.ts';
export { withoutLabels, type Signal } from './runs/signal.ts';
export * from './runs/ui.ts';
export { Triggers, type AttachRequest, type AttachResult, type AttachedInfo } from './triggers/triggers.ts';
export type { Keep } from './triggers/turns.ts';
/** How signals arrive: a sink subscribes. */
export type { Observable } from 'rxjs';
