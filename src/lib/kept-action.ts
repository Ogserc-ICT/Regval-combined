"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from "react";

/**
 * useActionState for a form that keeps what was typed when the server refuses it.
 *
 * Passing an action straight to <form action> makes React reset every field after
 * each submit, refused or not, so a single wrong value wiped the whole form. Here
 * the form is submitted from onSubmit instead (no automatic reset):
 *  - refused: every value stays, and the first field with an error is scrolled
 *    into view and focused (else the list of reasons is shown);
 *  - saved (ok: true): the form is reset as before (unless resetOnSuccess is false).
 *
 * Put `ref` and `onSubmit` on the <form>. An onSubmit of the caller's own that
 * calls preventDefault (a confirm dialog declined) stops the submit.
 */
export function useKeptAction<S>(
  action: (prev: S, form: FormData) => Promise<S>,
  initial: S,
  { resetOnSuccess = true }: { resetOnSuccess?: boolean } = {},
) {
  const [state, dispatch, pending] = useActionState(action as (prev: Awaited<S>, form: FormData) => Promise<S>, initial as Awaited<S>);
  const ref = useRef<HTMLFormElement>(null);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const form = new FormData(e.currentTarget, submitter ?? undefined);
    startTransition(() => dispatch(form));
  };

  useEffect(() => {
    const form = ref.current;
    if (!state || !form) return;
    // ActionResult has ok; the sign-in style { error, fieldErrors } is only ever a refusal.
    if ((state as { ok?: boolean }).ok === true) {
      if (resetOnSuccess) form.reset();
      return;
    }
    showFirstError(form);
  }, [state, resetOnSuccess]);

  return { state, onSubmit, pending, ref };
}

/** Scroll to and focus the first field with an error; else show the reasons. */
export function showFirstError(form: HTMLFormElement) {
  const error = form.querySelector<HTMLElement>("[data-field-error]");
  if (error) {
    const field = error.parentElement?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea");
    (field ?? error).scrollIntoView({ block: "center", behavior: "smooth" });
    field?.focus({ preventScroll: true });
    return;
  }
  const reasons = form.querySelector<HTMLElement>("[data-form-errors]") ?? form.ownerDocument.querySelector<HTMLElement>("[data-form-errors]");
  reasons?.scrollIntoView({ block: "center", behavior: "smooth" });
}
