import "server-only";
import { lagosMinuteOfDay } from "@/domain/dates";
import { principalLgaChoices } from "@/domain/registration/lga";
import type { LoadedSubmission } from "@/server/services/submissions/load";
import { registrationLists } from "@/server/services/reference";
import { getSettings } from "@/server/services/settings";
import type { DbOrTx } from "@/server/db/connect";
import type { SubmissionFormLists, SubmissionFormValues } from "./submission-form";

export async function formLists(db: DbOrTx): Promise<SubmissionFormLists> {
  const [l, settings] = await Promise.all([registrationLists(db), getSettings(db)]);
  const formOf = (category: string) => l.ref.forms.find((f) => f.category === category)?.form;
  // Every form an activity can lead to at any capacity, so the Document
  // conditions section never hides a question that could matter.
  const activityForms: Record<string, string[]> = {};
  for (const a of l.ref.activities) {
    const cats = [a.cat10MwPlus, a.cat1To10Mw, a.catBelow1Mw, ...(a.code === "SUP" ? [settings.supplyRetailCategoryAt1MW] : [])];
    activityForms[a.code] = [...new Set(cats.map(formOf).filter((f): f is string => !!f))];
  }
  return {
    lga: principalLgaChoices(l.lga),
    registrantType: l.registrantType,
    licenceStatus: l.licenceStatus,
    channel: l.channel,
    activities: l.ref.activities.filter((a) => a.active !== false).map((a) => ({ code: a.code, name: a.name })),
    forms: l.ref.forms.map((f) => ({ form: f.form, title: f.title, category: f.category })),
    categories: l.ref.fees.filter((f) => f.category !== "I").map((f) => f.category),
    conditions: l.ref.conditions.map((c) => ({
      ...c,
      documents: l.ref.formDocs.filter((d) => d.requiredWhen === c.key).map((d) => ({ form: d.form, document: d.document })),
    })),
    activityForms,
  };
}

const hhmm = (d: Date) => {
  const m = lagosMinuteOfDay(d);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export function blankValues(today: string): SubmissionFormValues {
  return {
    filingType: "NEW",
    formFiled: "",
    linkedRegistrationNo: "",
    registeredName: "",
    tradingName: "",
    dateSubmitted: today,
    received: null,
    registrantType: "",
    cacNo: "",
    tin: "",
    registeredAddress: "",
    principalLga: "",
    otherLgas: "",
    townsEstates: "",
    primaryActivity: "",
    otherActivities: [],
    installedCapacityMw: "",
    customers: "",
    licenceStatus: "",
    licences: [],
    complianceOfficer: "",
    phone: "",
    email: "",
    operatingOnEffectiveDate: "",
    plannedStartDate: "",
    approvedWaiver: "",
    categoryOverride: "",
    overrideReason: "",
    conditions: {},
    formSectionsNotComplete: "",
    capacityInSectionsMw: "",
    remarks: "",
  };
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function valuesFrom(l: LoadedSubmission): SubmissionFormValues {
  // The forms on the saved checklist: these can differ from the form filed
  // when an evaluator re-categorises the entry (accept and re-categorise).
  const checklistForms = [...new Set([l.a.documents.form, ...l.a.documents.items.map((d) => d.form)].filter((f): f is string => !!f))];
  return { ...valuesFromParts(l.row, l.otherActivities, l.licences), checklistForms };
}

export function valuesFromParts(
  r: LoadedSubmission["row"],
  otherActivities: string[],
  licences: { licenceNo: string | null; expiryDate: string | null }[],
): SubmissionFormValues {
  const yn = (v: boolean | null | undefined) => (v === true ? "Y" : v === false ? "N" : "");
  return {
    id: r.id,
    filingType: r.filingType,
    formFiled: str(r.formFiled),
    linkedRegistrationNo: str(r.linkedRegistrationNo),
    registeredName: r.registeredName,
    tradingName: str(r.tradingName),
    dateSubmitted: r.dateSubmitted,
    received: { time: hhmm(r.receivedAt), channel: r.submissionChannel, deemed: r.deemedReceiptDate },
    registrantType: str(r.registrantType),
    cacNo: str(r.cacNo),
    tin: str(r.tin),
    registeredAddress: str(r.registeredAddress),
    principalLga: str(r.principalLga),
    otherLgas: str(r.otherLgas),
    townsEstates: str(r.townsEstates),
    primaryActivity: str(r.primaryActivity),
    otherActivities,
    installedCapacityMw: str(r.installedCapacityMw),
    customers: str(r.customers),
    licenceStatus: str(r.licenceStatus),
    licences: licences.map((x) => ({ licenceNo: str(x.licenceNo), expiryDate: str(x.expiryDate) })),
    complianceOfficer: str(r.complianceOfficer),
    phone: str(r.phone),
    email: str(r.email),
    operatingOnEffectiveDate: str(r.operatingOnEffectiveDate),
    plannedStartDate: str(r.plannedStartDate),
    approvedWaiver: r.approvedWaiver ? String(r.approvedWaiver / 100) : "",
    categoryOverride: str(r.categoryOverride),
    overrideReason: str(r.overrideReason),
    conditions: {
      multi_state_licensee: yn(r.condMultiState),
      generation_for_sale: yn(r.condGenerationForSale),
      grid_connected: yn(r.condGridConnected),
      interconnected_minigrid: yn(r.condInterconnectedMinigrid),
      f_distribution: yn(r.condFDistribution),
      f_trading: yn(r.condFTrading),
      g_disco_bulk_supply: yn(r.condDiscoBulkSupply),
      sub_franchise: yn(r.condSubFranchise),
    },
    formSectionsNotComplete: str(r.formSectionsNotComplete),
    capacityInSectionsMw: str(r.capacityInSectionsMw),
    remarks: str(r.remarks),
  };
}
