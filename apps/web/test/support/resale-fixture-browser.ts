import { expect } from "vitest";

export type ReadMode = "page" | "empty" | "refused" | "unavailable" | "not-bound" | "stub";

interface KeyboardProbe {
  arm(mode: ReadMode): Promise<void>;
  tabTo(selector: string): Promise<boolean>;
  press(key: string): Promise<void>;
  status(text: string): Promise<void>;
  focused(label: string): Promise<void>;
  count(): Promise<number>;
  release(): Promise<void>;
}

export async function fixtureKeyboard(probe: KeyboardProbe, locale: "ko" | "en", recovery: boolean) {
  const ko = locale === "ko";
  const query = recovery ? "get_operation_recovery" : "list_open_listings";
  const follow = recovery ? (ko ? "이 워터마크까지 영수증 조회" : "Read receipt through this cut") : (ko ? "다음 페이지" : "Next page");
  const loading = ko ? "fixture 조회 중" : "Reading fixture";
  await probe.arm(recovery ? "stub" : "page");
  expect(await probe.tabTo("details:has(> [role=status][aria-atomic]) > summary")).toBe(true);
  await probe.press("Enter");
  expect(await probe.tabTo("details:has(> [role=status][aria-atomic]) > .actions button:last-child")).toBe(true);
  await probe.focused(query);
  await probe.press("Enter");
  await probe.status(loading);
  await probe.press("Space");
  await probe.focused(query);
  expect(await probe.count()).toBe(1);
  await probe.release();
  await probe.status(recovery ? "CUT_AVAILABLE" : "row · LISTED");
  await probe.focused(follow);
  expect(await probe.count()).toBe(1);

  await probe.arm(recovery ? "stub" : "empty");
  await probe.press("Space");
  await probe.status(loading);
  await probe.press("Enter");
  await probe.focused(follow);
  expect(await probe.count()).toBe(2);
  await probe.release();
  await probe.status(recovery ? "ACCEPTED" : ko ? "열린 fixture 판매 목록이 없습니다" : "No open fixture listings");
  await probe.focused(query);
  expect(await probe.count()).toBe(2);
  if (recovery) {
    await probe.status(ko ? "계속 차단" : "stays blocked");
    return;
  }

  for (const [mode, text] of [
    ["refused", ko ? "접근이 제한" : "access is restricted"],
    ["unavailable", ko ? "조회를 사용할 수 없습니다" : "Fixture read unavailable"],
    ["not-bound", ko ? "루프백" : "loopback"],
  ] as const) {
    await probe.arm(mode);
    await probe.press("Enter");
    await probe.status(loading);
    await probe.release();
    await probe.status(text);
    await probe.focused(query);
  }
  expect(await probe.count()).toBe(5);
}
