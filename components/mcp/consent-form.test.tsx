// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { mcpCopy } from "@/lib/copy-mcp";

import { ConsentForm } from "./consent-form";

const fields = { client_id: "c1", redirect_uri: "https://x.test/cb", state: "s", code_challenge: "ch", code_challenge_method: "S256", resource: "https://k.test/api/mcp" };

describe("ConsentForm", () => {
  it("lists the accepted workspaces, the client name with the unverified note, and both lists", () => {
    render(<ConsentForm locale="en" clientName="Claude" workspaces={[{ id: "w1", name: "Shop A" }, { id: "w2", name: "Shop B" }]} fields={fields} />);
    const t = mcpCopy.en.consent;
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Shop A", "Shop B"]);
    expect(screen.getByText(t.lead.replace("{client}", "Claude"))).toBeTruthy();
    expect(screen.getByText(t.unverified)).toBeTruthy();
    for (const line of [...t.canRead, ...t.never]) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByText(t.thirdParty)).toBeTruthy();
  });

  it("posts to the authorize route with every field, the locale and two decision buttons", () => {
    const { container } = render(<ConsentForm locale="zh-HK" clientName="Claude" workspaces={[{ id: "w1", name: "Shop A" }]} fields={fields} />);
    const form = container.querySelector("form")!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/api/mcp/oauth/authorize");
    const hidden = Object.fromEntries([...container.querySelectorAll("input[type=hidden]")].map((i) => [(i as HTMLInputElement).name, (i as HTMLInputElement).value]));
    expect(hidden).toMatchObject({ ...fields, locale: "zh-HK" });
    const buttons = [...container.querySelectorAll("button[name=decision]")] as HTMLButtonElement[];
    expect(buttons.map((b) => b.value)).toEqual(["allow", "cancel"]);
  });

  it("with no workspace shows only the message and Cancel", () => {
    const { container } = render(<ConsentForm locale="en" clientName="Claude" workspaces={[]} fields={fields} />);
    expect(screen.getByText(mcpCopy.en.consent.noWorkspace)).toBeTruthy();
    const buttons = [...container.querySelectorAll("button[name=decision]")] as HTMLButtonElement[];
    expect(buttons.map((b) => b.value)).toEqual(["cancel"]);
  });
});
