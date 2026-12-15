import {
  LockUnreadableError,
  readCompiled,
  type CompiledPolicy,
} from "../compiled.js";
import { approvedOffFile } from "../approved-policy.js";
import type { Decision, HookInput, NeutralEvent } from "../contract.js";
import { emergencyActive } from "../dispatch/emergency.js";
import { withSteps } from "../dispatch/enrich.js";
import { pmcpArgs } from "../dispatch/pmcp-program.js";
import { guestFor, RUNTIMES } from "../runtimes/index.js";
import type { RuntimeAdapter } from "../runtimes/types.js";
import { failClosed } from "./fail-closed.js";
import { readStdin } from "./stdin.js";

const REFUSED =
  "pmcp hooks: the guard policy differs from the one the operator approved on this host, so every tool call is refused. Ask the operator to run pmcp project in their own terminal; a bare pmcp project is the only call that passes.";
const NOTICE =
  "pmcp hooks: the guard policy differs from the one the operator approved on this host; tool calls are refused until the operator runs pmcp project.";
const UNAPPROVED =
  "pmcp hooks: the guard policy is not yet approved on this host; the next pmcp project records it as approved.";

// The verified policy, or null when it cannot be read while an approved record exists: the
// record, not a missing file, then decides.
export function compiledBeside(
  root: string,
  approved: unknown,
): CompiledPolicy | null {
  try {
    return readCompiled(root);
  } catch (error) {
    if (error instanceof LockUnreadableError || approved === null) throw error;
    return null;
  }
}

function delivered(input: HookInput): boolean {
  return RUNTIMES[input.runtime].capabilities.context.includes(input.event);
}

// One step that runs pmcp project and nothing more; it cannot weaken a guard without the operator.
function barePmcpProject(input: HookInput): boolean {
  const tool = withSteps(input).tool;
  if (tool?.kind !== "shell" || !tool.steps || tool.steps.length !== 1)
    return false;
  const step = tool.steps[0]!;
  if (step.assigned.length > 0 || step.redirects.length > 0) return false;
  if ((tool.redirects ?? []).length > 0) return false;
  const args = pmcpArgs(step.argv);
  return args?.length === 1 && args[0] === "project";
}

function readInput(
  projected: RuntimeAdapter,
  event: NeutralEvent,
  root: string,
  compiled: CompiledPolicy | null,
): { adapter: RuntimeAdapter; input: HookInput | null } {
  try {
    const payload: unknown = JSON.parse(readStdin() || "{}");
    const adapter = compiled
      ? guestFor(projected, payload, compiled.targets)
      : projected;
    const native = adapter.nativeEvent(event);
    return {
      adapter,
      input: native ? adapter.normalize(native, payload, root) : null,
    };
  } catch {
    return { adapter: projected, input: null };
  }
}

// The projected policy is not the approved one: tool calls fail closed, other events pass with
// a notice. The approved policy's emergency switch still turns the guards off.
export function outsideApproval(
  projected: RuntimeAdapter,
  event: NeutralEvent,
  root: string,
  compiled: CompiledPolicy | null,
): string {
  const { adapter, input } = readInput(projected, event, root, compiled);
  const silent = adapter.silent ? adapter.silent(event) : "";
  if (emergencyActive(root, approvedOffFile(root))) return silent;
  if (event === "before_tool") {
    if (input && barePmcpProject(input)) return silent;
    return failClosed(adapter, event, root, new Error(REFUSED), true);
  }
  if (
    input &&
    (event === "session_start" || event === "prompt") &&
    delivered(input)
  )
    return adapter.render(input, { context: [NOTICE] }).stdout;
  return silent;
}

// Without a record the hook works as before and says once per session that nothing is approved.
export function unapprovedNotice(
  input: HookInput,
  decision: Decision,
): Decision {
  if (input.event !== "session_start" || !delivered(input)) return decision;
  return { ...decision, context: [...(decision.context ?? []), UNAPPROVED] };
}
