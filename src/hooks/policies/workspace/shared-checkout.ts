// Warn about shared-checkout edits because they can prevent every session from syncing main.

import { dirname } from "node:path";

import type { Decision, HookInput } from "../../contract.js";
import {
  checkoutOf,
  hasLinkedWorktrees,
  type Checkout,
} from "../../../sessions/checkout.js";
import { onlyKeys, pass, type Policy, type PolicyContext } from "../types.js";
import { claimantNotice, claimantRefusal, claimants } from "./claimants.js";
import { addTouched, stillDirty } from "./leftovers.js";

export interface SharedCheckoutOptions {
  readonly warnOnSession: boolean;
  readonly trackEdits: boolean;
  readonly warnClaimants: boolean;
  readonly denyForeignClaimants: boolean;
  readonly laneScoped: boolean;
}

type Context = PolicyContext<SharedCheckoutOptions>;

const shared = (checkout: Checkout): boolean =>
  checkout.main && hasLinkedWorktrees(checkout);

function flag(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  fallback = true,
): boolean {
  const value = raw[key] ?? fallback;
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
  return value;
}

function sessionWarning(input: HookInput, ctx: Context): string[] {
  const checkout = checkoutOf(input.cwd);
  const record = ctx.store.registry.get(input.session.id);
  if (
    !ctx.options.warnOnSession ||
    !checkout ||
    !shared(checkout) ||
    record?.sharedWarned
  )
    return [];
  ctx.store.registry.upsert(input.session.id, { sharedWarned: true });
  return [
    `This session works in the shared checkout ${checkout.root}, not a linked worktree. Keep to reading, syncing and delivering here; make changes in a linked worktree (pmcp git worktree create) or a scratch worktree.`,
  ];
}

function leftovers(input: HookInput, ctx: Context): string[] {
  const record = ctx.store.registry.get(input.session.id);
  const touched = record?.sharedTouched ?? [];
  if (!ctx.options.trackEdits || !record?.sharedRoot || touched.length === 0)
    return [];
  const dirty = new Set(
    stillDirty(
      record.sharedRoot,
      touched.map((entry) => entry.path),
    ),
  );
  const left = touched.filter((entry) => dirty.has(entry.path));
  const key = left
    .map((entry) => entry.path)
    .sort()
    .join(",");
  ctx.store.registry.upsert(input.session.id, {
    sharedTouched: left,
    sharedNoticed: key,
  });
  if (left.length === 0 || key === record.sharedNoticed) return [];
  const listed = left
    .slice(0, 6)
    .map((entry) => entry.path)
    .join(", ");
  const more = left.length > 6 ? ", ..." : "";
  return [
    `You left ${left.length} uncommitted file(s) in the shared checkout ${record.sharedRoot}: ${listed}${more}. Syncing the shared main refuses while they stay; land them within this task or move them to a scratch worktree.`,
  ];
}

function onEdit(input: HookInput, ctx: Context): Decision {
  const target = input.tool?.paths[0];
  const checkout = target ? checkoutOf(dirname(target)) : null;
  if (!target || !checkout) return pass;
  const lines: string[] = [];
  const record = ctx.store.registry.get(input.session.id);
  const lane = record?.lane ?? process.env["ARKS_LANE"]?.trim();
  const checkClaimants =
    ctx.options.warnClaimants || ctx.options.denyForeignClaimants;
  const others = checkClaimants
    ? claimants(ctx.store, input.session.id, checkout.root, {
        ...(lane ? { lane } : {}),
        laneScoped: ctx.options.laneScoped,
      })
    : [];
  if (
    others.length > 0 &&
    ctx.options.denyForeignClaimants &&
    !shared(checkout)
  ) {
    return {
      verdict: "deny",
      reason: claimantRefusal(checkout.root, others),
    };
  }
  if (others.length > 0 && ctx.options.warnClaimants)
    lines.push(claimantNotice(checkout.root, others));
  if (!ctx.options.trackEdits || !shared(checkout))
    return lines.length > 0 ? { context: lines } : pass;
  ctx.store.registry.upsert(input.session.id, {
    sharedRoot: checkout.root,
    sharedTouched: addTouched(
      record?.sharedTouched ?? [],
      checkout.root,
      target,
    ),
    sharedEditNoticed: true,
  });
  if (!record?.sharedEditNoticed) {
    lines.push(
      `You are editing the shared checkout ${checkout.root}, not a linked worktree. Deliver this change within the task, or make it in a linked or scratch worktree; an edit left here blocks syncing the shared main.`,
    );
  }
  return lines.length > 0 ? { context: lines } : pass;
}

export const sharedCheckout: Policy<SharedCheckoutOptions> = {
  id: "git.shared_checkout",
  events: ["session_start", "prompt", "before_tool"],
  tools: ["edit"],
  fail: "open",
  defaultMode: "warn",
  options(raw) {
    onlyKeys(raw, [
      "enabled",
      "warn_on_session",
      "track_edits",
      "warn_claimants",
      "deny_foreign_claimants",
      "lane_scoped",
    ]);
    return {
      warnOnSession: flag(raw, "warn_on_session"),
      trackEdits: flag(raw, "track_edits"),
      warnClaimants: flag(raw, "warn_claimants"),
      denyForeignClaimants: flag(raw, "deny_foreign_claimants", false),
      laneScoped: flag(raw, "lane_scoped", false),
    };
  },
  evaluate(input, ctx): Decision {
    if (!input.session.id) return pass;
    if (input.event === "before_tool") return onEdit(input, ctx);
    const lines = sessionWarning(input, ctx);
    if (input.event === "prompt") lines.push(...leftovers(input, ctx));
    return lines.length > 0 ? { context: lines } : pass;
  },
};
