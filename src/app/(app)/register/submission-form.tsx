"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useDraftRows } from "@/lib/drafts-client";
import { ReceiptFields } from "@/components/receipt-fields";
import { ActionForm, type FormAction } from "@/components/action-form";
import { Button, Card, CardBody, CardHeader, Field, Input, Select, Textarea } from "@/components/ui";

export type SubmissionFormLists = {
  lga: string[];
  registrantType: string[];
  licenceStatus: string[];
  channel: string[];
  activities: { code: string; name: string }[];
  forms: { form: string; title: string; category: string }[];
  categories: string[];
  /** Each condition with the documents it switches to N/A when answered N. */
  conditions: { key: string; question: string; documents: { form: string; document: string }[] }[];
  /** Activity code → every form it can lead to, at any capacity. */
  activityForms: Record<string, string[]>;
};

export type SubmissionFormValues = {
  id?: string;
  filingType: string;
  formFiled: string;
  linkedRegistrationNo: string;
  registeredName: string;
  tradingName: string;
  dateSubmitted: string;
  /** Set once saved: the receipt is then fixed (para 10(3)). */
  received?: { time: string; channel: string; deemed: string } | null;
  registrantType: string;
  cacNo: string;
  tin: string;
  registeredAddress: string;
  principalLga: string;
  otherLgas: string;
  townsEstates: string;
  primaryActivity: string;
  otherActivities: string[];
  installedCapacityMw: string;
  customers: string;
  licenceStatus: string;
  licences: { licenceNo: string; expiryDate: string }[];
  complianceOfficer: string;
  phone: string;
  email: string;
  operatingOnEffectiveDate: string;
  plannedStartDate: string;
  approvedWaiver: string;
  categoryOverride: string;
  overrideReason: string;
  conditions: Record<string, string>;
  /** Saved entries: the forms on the current checklist (may differ from the form filed after re-categorising). */
  checklistForms?: string[];
  formSectionsNotComplete: string;
  capacityInSectionsMw: string;
  remarks: string;
};

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <CardBody className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{children}</CardBody>
    </Card>
  );
}

function Options({ items, blank = "—" }: { items: string[] | { value: string; label: string }[]; blank?: string | null }) {
  return (
    <>
      {blank !== null ? <option value="">{blank}</option> : null}
      {items.map((i) =>
        typeof i === "string" ? (
          <option key={i} value={i}>
            {i}
          </option>
        ) : (
          <option key={i.value} value={i.value}>
            {i.label}
          </option>
        ),
      )}
    </>
  );
}

export function SubmissionForm<T>({
  action,
  lists,
  values,
  mode,
}: {
  action: FormAction<T>;
  lists: SubmissionFormLists;
  values: SubmissionFormValues;
  /** draft: a Register row started before Phase 9 by the old Registry intake, saved under its existing ACK. */
  mode: "new" | "edit" | "draft";
}) {
  const locked = mode !== "new";
  const [filing, setFiling] = useState(values.filingType);
  const [operating, setOperating] = useState(values.operatingOnEffectiveDate);
  const [formFiled, setFormFiled] = useState(values.formFiled);
  const [primary, setPrimary] = useState(values.primaryActivity);
  const [override, setOverride] = useState(values.categoryOverride);
  const [others, setOthers] = useState<string[]>(values.otherActivities);
  const [licences, setLicences] = useState(values.licences.length ? values.licences : [{ licenceNo: "", expiryDate: "" }]);
  // After an idle sign-out, make room for every row the person had added (Phase 8c).
  useDraftRows(({ counts, values: typed }) => {
    if (typed.otherActivities) setOthers(Array.from({ length: counts.otherActivities ?? 0 }, (_, i) => typed.otherActivities[i] ?? ""));
    if (counts.licenceNo && counts.licenceNo > licences.length) {
      setLicences([...licences, ...Array.from({ length: counts.licenceNo - licences.length }, () => ({ licenceNo: "", expiryDate: "" }))]);
    }
  });
  const activityOptions = lists.activities.map((a) => ({ value: a.code, label: `${a.name} (${a.code})` }));

  // Document conditions: only the questions that can change this registrant's
  // checklist are asked. The checklist is built from the form filed (or the
  // overridden category's form) plus the forms of the other activities; a
  // question tied only to documents on other forms has no effect, so it is
  // not shown (its saved value, if any, is kept unchanged).
  const overrideForm = override ? lists.forms.find((f) => f.category === override)?.form : undefined;
  const checklistForms = [
    ...new Set([formFiled, overrideForm, ...(values.checklistForms ?? []), ...[primary, ...others].flatMap((a) => (a ? lists.activityForms[a] ?? [] : []))].filter((f): f is string => !!f)),
  ];
  const conditionRows = lists.conditions
    .filter((c) => c.key !== "holds_any_licence")
    .map((c) => ({ ...c, docs: c.documents.filter((d) => checklistForms.includes(d.form)) }));
  const askedConditions = formFiled ? conditionRows.filter((c) => c.docs.length > 0) : [];
  const unaskedConditions = formFiled ? conditionRows.filter((c) => c.docs.length === 0) : conditionRows;

  return (
    <ActionForm action={action} submitLabel={mode === "new" ? "Save submission" : mode === "draft" ? "Save on the Register" : "Save changes"} pendingLabel="Saving…" hidden={values.id ? { id: values.id } : undefined}>
      {(fe) => {
        const err = (k: string) => fe[k];
        return (
          <div className="flex flex-col gap-6">
            <Section title="Submission" description={mode === "new" ? "Saving issues the next ACK number in the year of the deemed receipt date." : mode === "draft" ? "Started before the Registry left this app, under its ACK. Saving prices it and opens the payment step." : undefined}>
              <Field label="Filing type *" htmlFor="filingType" errors={err("filingType")}>
                <Select id="filingType" name="filingType" value={filing} onChange={(e) => setFiling(e.target.value)} disabled={locked}>
                  <option value="NEW">New registration</option>
                  <option value="UPDATE">Update: material change (para 16(1))</option>
                  <option value="ANNUAL">Annual confirmation (para 16(2))</option>
                </Select>
                {locked ? <input type="hidden" name="filingType" value={filing} /> : null}
              </Field>
              <Field label="Form filed *" htmlFor="formFiled" errors={err("formFiled")}>
                <Select id="formFiled" name="formFiled" value={formFiled} onChange={(e) => setFormFiled(e.target.value)}>
                  <Options items={lists.forms.filter((f) => f.form !== "REG-01I").map((f) => ({ value: f.form, label: `${f.form} · ${f.title}` }))} />
                </Select>
              </Field>
              {filing !== "NEW" ? (
                <Field label="Linked registration no. *" htmlFor="linkedRegistrationNo" hint="The OGSERC registration number this filing is for." errors={err("linkedRegistrationNo")}>
                  <Input id="linkedRegistrationNo" name="linkedRegistrationNo" defaultValue={values.linkedRegistrationNo} placeholder="OGSERC/REG/2026/D-GEN/0001" />
                </Field>
              ) : null}
              {/* The deemed receipt date (para 10(3)) sets the ACK year and the days late. */}
              <ReceiptFields
                channels={lists.channel}
                dateName="dateSubmitted"
                today={values.dateSubmitted}
                errors={fe}
                saved={values.received ? { date: values.dateSubmitted, time: values.received.time, channel: values.received.channel, deemed: values.received.deemed } : undefined}
              />
            </Section>

            <Section title="Identity and service area">
              <Field label="Registered name *" htmlFor="registeredName" errors={err("registeredName")} className="md:col-span-2">
                <Input id="registeredName" name="registeredName" defaultValue={values.registeredName} />
              </Field>
              <Field label="Trading name" htmlFor="tradingName">
                <Input id="tradingName" name="tradingName" defaultValue={values.tradingName} />
              </Field>
              <Field label="Registrant type" htmlFor="registrantType" errors={err("registrantType")}>
                <Select id="registrantType" name="registrantType" defaultValue={values.registrantType}>
                  <Options items={lists.registrantType} />
                </Select>
              </Field>
              <Field label="CAC no." htmlFor="cacNo" hint="RC, BN or IT followed by digits" errors={err("cacNo")}>
                <Input id="cacNo" name="cacNo" defaultValue={values.cacNo} autoComplete="off" />
              </Field>
              <Field label="TIN" htmlFor="tin" hint="Format not yet confirmed by Finance">
                <Input id="tin" name="tin" defaultValue={values.tin} autoComplete="off" />
              </Field>
              <Field label="Registered address" htmlFor="registeredAddress" className="md:col-span-2">
                <Input id="registeredAddress" name="registeredAddress" defaultValue={values.registeredAddress} />
              </Field>
              <Field label="Principal LGA *" htmlFor="principalLga" errors={err("principalLga")}>
                <Select id="principalLga" name="principalLga" defaultValue={values.principalLga}>
                  <Options items={lists.lga} />
                </Select>
              </Field>
              <Field label="Other LGAs served" htmlFor="otherLgas">
                <Input id="otherLgas" name="otherLgas" defaultValue={values.otherLgas} />
              </Field>
              <Field label="Towns / estates served" htmlFor="townsEstates" className="md:col-span-2">
                <Input id="townsEstates" name="townsEstates" defaultValue={values.townsEstates} />
              </Field>
            </Section>

            <Section title="Activities and capacity" description="The category is the highest of all activities (A, then B, then the highest fee). One installed capacity applies to every activity.">
              <Field label="Primary activity *" htmlFor="primaryActivity" errors={err("primaryActivity")} className="md:col-span-2">
                <Select id="primaryActivity" name="primaryActivity" value={primary} onChange={(e) => setPrimary(e.target.value)}>
                  <Options items={activityOptions} />
                </Select>
              </Field>
              <Field label="Installed capacity (MW)" htmlFor="installedCapacityMw" errors={err("installedCapacityMw")}>
                <Input id="installedCapacityMw" name="installedCapacityMw" inputMode="decimal" defaultValue={values.installedCapacityMw} />
              </Field>
              <div className="flex flex-col gap-2 md:col-span-2 xl:col-span-3">
                <span className="text-sm font-medium">Other activities</span>
                {others.map((o, i) => (
                  <div key={i} className="flex gap-2">
                    <Select name="otherActivities" value={o} onChange={(e) => setOthers(others.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Other activity ${i + 1}`}>
                      <Options items={activityOptions} />
                    </Select>
                    <Button type="button" variant="ghost" size="icon" onClick={() => setOthers(others.filter((_, j) => j !== i))} aria-label="Remove activity">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                {err("otherActivities") ? <p className="text-xs text-danger">{err("otherActivities").join(" ")}</p> : null}
                <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setOthers([...others, ""])}>
                  <Plus className="h-4 w-4" /> Add an activity
                </Button>
              </div>
              <Field label="Customers" htmlFor="customers">
                <Input id="customers" name="customers" inputMode="numeric" defaultValue={values.customers} />
              </Field>
            </Section>

            <Section title="Licences">
              <Field label="Licence status *" htmlFor="licenceStatus" errors={err("licenceStatus")} className="md:col-span-2">
                <Select id="licenceStatus" name="licenceStatus" defaultValue={values.licenceStatus}>
                  <Options items={lists.licenceStatus} />
                </Select>
              </Field>
              <div className="flex flex-col gap-2 md:col-span-2 xl:col-span-3">
                <span className="text-sm font-medium">Licences held (number and expiry)</span>
                {licences.map((l, i) => (
                  <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_11rem_auto]">
                    <Input name="licenceNo" defaultValue={l.licenceNo} placeholder="Licence / permit number" aria-label={`Licence ${i + 1} number`} />
                    <Input name="licenceExpiry" type="date" className="max-sm:col-start-1 max-sm:row-start-2" defaultValue={l.expiryDate} aria-label={`Licence ${i + 1} expiry`} />
                    <Button type="button" variant="ghost" size="icon" onClick={() => setLicences(licences.filter((_, j) => j !== i))} aria-label="Remove licence">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                {err("licences") ? <p className="text-xs text-danger">{err("licences").join(" ")}</p> : null}
                <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setLicences([...licences, { licenceNo: "", expiryDate: "" }])}>
                  <Plus className="h-4 w-4" /> Add a licence
                </Button>
              </div>
            </Section>

            <Section title="Contact">
              <Field label="Compliance officer" htmlFor="complianceOfficer">
                <Input id="complianceOfficer" name="complianceOfficer" defaultValue={values.complianceOfficer} />
              </Field>
              <Field label="Phone" htmlFor="phone" hint="11 digits starting with 0, or +234 and 10 digits" errors={err("phone")}>
                <Input id="phone" name="phone" inputMode="tel" defaultValue={values.phone} />
              </Field>
              <Field label="Email" htmlFor="email" errors={err("email")}>
                <Input id="email" name="email" type="email" defaultValue={values.email} />
              </Field>
            </Section>

            <Section title="Timeline and fees">
              <Field label="Operating on the Effective Date? *" htmlFor="operatingOnEffectiveDate" errors={err("operatingOnEffectiveDate")}>
                <Select id="operatingOnEffectiveDate" name="operatingOnEffectiveDate" value={operating} onChange={(e) => setOperating(e.target.value)}>
                  <option value="">—</option>
                  <option value="Y">Y: existing operator</option>
                  <option value="N">N: new operator</option>
                </Select>
              </Field>
              <Field label={`Planned start date${operating === "N" ? " *" : ""}`} htmlFor="plannedStartDate" hint="New operators register 30 days before they start." errors={err("plannedStartDate")}>
                <Input id="plannedStartDate" name="plannedStartDate" type="date" defaultValue={values.plannedStartDate} />
              </Field>
              <Field label="Approved waiver (₦)" htmlFor="approvedWaiver" hint="Reduces the registration fee (para 17(3))." errors={err("approvedWaiver")}>
                <Input id="approvedWaiver" name="approvedWaiver" inputMode="decimal" defaultValue={values.approvedWaiver} />
              </Field>
              <Field label="Category override" htmlFor="categoryOverride" errors={err("categoryOverride")}>
                <Select id="categoryOverride" name="categoryOverride" value={override} onChange={(e) => setOverride(e.target.value)}>
                  <Options items={lists.categories} blank="(calculated)" />
                </Select>
              </Field>
              <Field label="Override reason" htmlFor="overrideReason" errors={err("overrideReason")} className="md:col-span-2">
                <Input id="overrideReason" name="overrideReason" defaultValue={values.overrideReason} />
              </Field>
            </Section>

            <Section
              title="Document conditions"
              description="Some documents are only needed in certain cases. Only the questions that change this registrant's document checklist are asked here. Blank = the document is required; N (Isolated, for a mini-grid) = it becomes N/A. The licence copy follows the licence status."
            >
              {!formFiled ? (
                <p className="text-sm text-muted md:col-span-2 xl:col-span-3">Pick the form filed first; the questions that apply to it will appear here.</p>
              ) : askedConditions.length === 0 ? (
                <p className="text-sm text-muted md:col-span-2 xl:col-span-3">
                  Nothing to answer for {checklistForms.join(" + ")}. None of these documents depends on a condition, so every document on the checklist is required (the licence copy follows the licence status).
                </p>
              ) : (
                askedConditions.map((c) => {
                  // The mini-grid condition reads as a type: Interconnected = Y, Isolated = N
                  // (an isolated mini-grid needs no interconnection agreement).
                  const minigrid = c.key === "interconnected_minigrid";
                  const hint = `${minigrid ? "Isolated" : "N"} makes this document N/A: ${c.docs.map((d) => `${d.document} (${d.form})`).join("; ")}`;
                  return (
                    <Field key={c.key} label={minigrid ? "Mini-grid type" : c.question} htmlFor={`cond_${c.key}`} hint={hint}>
                      <Select id={`cond_${c.key}`} name={`cond_${c.key}`} defaultValue={values.conditions[c.key] ?? ""}>
                        <option value="">(blank: required)</option>
                        <option value="Y">{minigrid ? "Interconnected" : "Y"}</option>
                        <option value="N">{minigrid ? "Isolated" : "N"}</option>
                      </Select>
                    </Field>
                  );
                })
              )}
              {/* Questions that do not affect this checklist keep any saved answer unchanged. */}
              {unaskedConditions.map((c) => (
                <input key={c.key} type="hidden" name={`cond_${c.key}`} value={values.conditions[c.key] ?? ""} />
              ))}
            </Section>

            <Section title="Form sections summary" description="The detailed REG-01 sections are not held here; record what is incomplete and the capacity the sections state.">
              <Field label="Sections not complete" htmlFor="formSectionsNotComplete" className="md:col-span-2">
                <Input id="formSectionsNotComplete" name="formSectionsNotComplete" defaultValue={values.formSectionsNotComplete} placeholder="e.g. G, J" />
              </Field>
              <Field label="Capacity stated in sections (MW)" htmlFor="capacityInSectionsMw">
                <Input id="capacityInSectionsMw" name="capacityInSectionsMw" inputMode="decimal" defaultValue={values.capacityInSectionsMw} />
              </Field>
              <Field label="Remarks" htmlFor="remarks" className="md:col-span-2 xl:col-span-3">
                <Textarea id="remarks" name="remarks" defaultValue={values.remarks} />
              </Field>
            </Section>
          </div>
        );
      }}
    </ActionForm>
  );
}
