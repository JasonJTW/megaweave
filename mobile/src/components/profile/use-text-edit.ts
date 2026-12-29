import { useRef, useState } from "react";

import { useToast } from "@/components/toast";
import { useApiErrorMessage } from "@/i18n/display";

// Editing one saved text (name, bio): the new text shows right away, and the saved one
// comes back with an error message if the server refuses it.
export function useTextEdit(
  saved: string,
  save: (value: string) => Promise<void>,
  failedMessage: string,
) {
  const toast = useToast();
  const apiErrorMessage = useApiErrorMessage();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  // Unlike state, blocks a second submit in the same tick (return key and button).
  const inFlight = useRef(false);

  async function saveDraft() {
    if (draft === null || inFlight.current) return;
    setDraft(null);
    if (draft === saved) return;
    inFlight.current = true;
    setSaving(draft);
    try {
      await save(draft);
    } catch (error) {
      toast(apiErrorMessage(error, failedMessage), "error");
    } finally {
      inFlight.current = false;
      setSaving(null);
    }
  }

  return {
    /** What to show while not editing. */
    value: saving ?? saved,
    /** The text being typed, or null while not editing. */
    draft,
    setDraft,
    isSaving: saving !== null,
    start: () => setDraft(saved),
    cancel: () => setDraft(null),
    submit: () => void saveDraft(),
  };
}
