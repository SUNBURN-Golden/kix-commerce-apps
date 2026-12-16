import { describe, expect, it } from "vitest";
import { useBrowser } from "../../src/suite";

describe("booking rights after resale", () => {
  const suite = useBrowser();
  it("retires the seller's ticket and links the new right to the same event", async () => {
    const page = await suite.newPage();
    await page.goto(suite.origin + "/booking/evt_lanterns?lang=en");
    await page.locator("#booking-place").click();
    await page.locator("#booking-confirm").click();
    const ticket = page.locator("article.ticket");
    const original = await ticket.locator("dd").nth(1).innerText();
    await ticket.locator('a[href^="/resale"]').click();
    await page.locator("#resale-ask").fill("Ask label");
    await page.locator('#resale-form button[type="submit"]').click();
    await page.getByRole("heading", { name: "Ask label" }).waitFor();
    await page.getByRole("button", { name: "Transfer (simulated)", exact: true }).click();
    const replacement = await ticket.locator("dd").nth(1).innerText();
    expect(replacement).not.toBe(original);
    await ticket.locator("a").click();
    await page.locator("#admission-event").waitFor();
    expect(await page.locator("#admission-event").inputValue()).toBe("evt_lanterns");
    expect(new URL(page.url()).searchParams.get("rightsRef")).toBe(replacement);
    await page.goBack();
    await page.locator("#resale-ask").waitFor();
    await page.goBack();
    await ticket.getByText("Booking transferred").waitFor();
    expect(await ticket.locator("dd").nth(1).innerText()).toBe(original);
    expect(await ticket.locator("a").count()).toBe(0);
    await page.close();
  });

  it("blocks a stale fixture before sending when current booking is NOT_BOUND", async () => {
    const page = await suite.newPage();
    await page.goto(suite.origin + "/booking/evt_lanterns?lang=en");
    await page.locator("[data-commerce-branch=admission]").click();
    await page.locator("[data-commerce-step=reservation-clock]").click();
    const next = page.locator("[data-commerce-step=register-show]");
    await next.waitFor();
    await page.context().setOffline(true);
    await page.getByText(/This fixture cannot verify/).waitFor();
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Read current booking" }).click();
    await page.getByText("NOT_BOUND", { exact: true }).first().waitFor();
    expect(await next.isDisabled()).toBe(true);
    await page.close();
  });
});
