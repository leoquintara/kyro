export { GatewayEngine } from './engine.js';
export { ItemStore } from './store.js';
export {
  classify,
  baseClassification,
  classFromAnnotations,
  classFromManifest,
} from './classifier.js';
export type {
  AuditEntry,
  AuditSink,
  Channel,
  ChannelCapabilities,
  Classification,
  DecisionSink,
  GatewayConfig,
  InterceptResult,
  PolicyEngine,
  ResolveOutcome,
  RiskClass,
  ToolAnnotations,
  ToolClassManifest,
  ToolDescriptor,
  UpstreamConnection,
} from './types.js';
export { SEVERITY, DEFAULT_TTL_MS } from './types.js';
export { McpUpstreamConnection } from './mcp-upstream.js';
export { createKyroServer, startExpirySweep, type KyroServerOptions } from './mcp-server.js';
