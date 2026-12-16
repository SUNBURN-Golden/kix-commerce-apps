import { messages as sourceCopy } from "./i18n/messages/admission-desk";
import { connectedHandler } from "./connectivity/write-guard";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type AdmissionPresentation } from "@kix/protocol-adapter";
import { protocol } from "./connectivity/desk-protocol";
import type { AdmissionDeskCommand } from "./pages/AdmissionCredentialPanel";
import { reservationIds } from "./reservation-desk";
import { claimCurrentDeskAttempt, COUNTER_EXHAUSTED, nextDeskAttempt, readDeskAttempt, writeDeskAttempt } from "./desk-attempts";

export const ADMISSION_CLOCK_AT = "2099-01-01T00:00:00.000Z";
export const ADMISSION_EXPIRES_AT = "2099-06-01T00:00:00.000Z";
const DESK_HOLDER = "desk-buyer";
const DESK_REQUEST = "desk-request";
const DESK_VERSION = 1;

export function useAdmissionDesk(eventId: string, gateId: string) {
  const [presentation, setPresentation] = useState<AdmissionPresentation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const box = useRef({ generation: 0, sending: false }).current;
  const refresh = useCallback(async (generation: number) => {
    const current = () => generation === box.generation;
    const trimmed = eventId.trim();
    if (!trimmed) {
      setPresentation(null);
      return;
    }
    const ids = reservationIds(trimmed);
    const next = await protocol.presentAdmission({
      rightId: ids.issuanceId,
      version: DESK_VERSION,
      holderRole: DESK_HOLDER,
    });
    if (current()) setPresentation(next);
  }, [eventId, box]);

  useLayoutEffect(() => {
    const generation = ++box.generation;
    box.sending = false;
    setPending(false);
    setPresentation(null);
    setError(null);
    refresh(generation).catch((reason: unknown) => {
      if (generation === box.generation) setError(message(reason));
    });
    return () => { box.generation++; };
  }, [refresh, box]);

  async function run(command: AdmissionDeskCommand) {
    if (!connectedHandler()) return;
    const trimmed = eventId.trim();
    if (!trimmed || box.sending) {
      return;
    }
    const attempt = claimCurrentDeskAttempt(trimmed, readAttempt, writeAttempt);
    if (attempt === null) {
      setError(COUNTER_EXHAUSTED);
      return;
    }
    const ids = reservationIds(trimmed);
    const idempotencyKey = `desk-admission-${command}:${ids.issuanceId}:${attempt}`;
    const gateRole = gateId.trim() || "gate-main";
    // Invalidate any initial read still pending for this selection.
    const generation = ++box.generation;
    box.sending = true;
    setPending(true);
    setError(null);
    try {
      switch (command) {
        case "adopt_issued":
          await protocol.adoptAdmissionIssued({
            rightId: ids.issuanceId,
            reservationId: ids.reservationId,
            idempotencyKey,
          });
          break;
        case "advance_mock_clock":
          await protocol.advanceAdmissionClock({
            idempotencyKey: `desk-admission-${command}:${trimmed}:${attempt}`,
            nowAt: ADMISSION_CLOCK_AT,
          });
          break;
        case "authorize":
          await protocol.authorizeAdmissionCredential({
            admissionId: ids.admissionId,
            rightId: ids.issuanceId,
            version: DESK_VERSION,
            holderRole: DESK_HOLDER,
            gateRole,
            request: DESK_REQUEST,
            expiresAt: ADMISSION_EXPIRES_AT,
            idempotencyKey,
          });
          break;
        case "consume":
          await protocol.consumeAdmissionCredential({
            consumeId: ids.consumeId,
            rightId: ids.issuanceId,
            version: DESK_VERSION,
            gateRole,
            request: DESK_REQUEST,
            idempotencyKey,
          });
          break;
        case "reconcile":
          await protocol.reconcileAdmission({ rightId: ids.issuanceId, idempotencyKey });
          break;
      }
      if (command === "reconcile") {
        // A second reconcile checks the case again instead of replaying this receipt.
        writeAttempt(trimmed, nextDeskAttempt(readAttempt(trimmed)));
      }
      if (generation === box.generation) await refresh(generation);
    } catch (reason) {
      writeAttempt(trimmed, nextDeskAttempt(readAttempt(trimmed)));
      if (generation !== box.generation) return;
      setError(message(reason));
      try {
        await refresh(generation);
      } catch {
        // The command error stays on the panel.
      }
    } finally {
      if (generation === box.generation) {
        box.sending = false;
        setPending(false);
      }
    }
  }

  return { presentation, error, pending, run };
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : sourceCopy.en["s1n"];
}

function readAttempt(eventId: string): number | null {
  return readDeskAttempt("admission", eventId);
}

function writeAttempt(eventId: string, attempt: number | null): boolean {
  return writeDeskAttempt("admission", eventId, attempt);
}
