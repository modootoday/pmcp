import { describe, expect, it } from "vitest";

import { MAILBOX_ON, scratchStore } from "../hooks/helpers.js";

describe("mailbox message ids", () => {
  it("sort in the order one process sent them, even inside one millisecond", () => {
    const store = scratchStore({ mailbox: MAILBOX_ON });
    const sent = Array.from({ length: 200 }, (_, index) =>
      store.mailbox.send({
        from: { alias: "operator" },
        to: ["alias:dani"],
        body: `message ${index}`,
      }),
    );
    const ids = sent.map((message) => message.id);
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids.map((id) => id.split("-")[0])).size).toBe(ids.length);
  });
});
