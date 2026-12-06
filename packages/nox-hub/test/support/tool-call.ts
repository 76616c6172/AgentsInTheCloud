export { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";

// SAFETY: These tool tests don't use durable execution services and supply their own project scope.
const dummyToolApi = {} as ToolExecutionApi;
export { dummyToolApi };
