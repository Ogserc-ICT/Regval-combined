/**
 * The "all LGAs" choice for the Principal LGA on a registration entry, for an
 * operator covering the whole of Ogun State. It is fixed here rather than in the
 * admin-editable LGA list, which also feeds the own-use form (one site, one LGA).
 */
export const ALL_LGAS = "All LGAs (statewide)";

/** The Principal LGA choices on a registration entry: "all" first, then the list. */
export const principalLgaChoices = (lgas: string[]): string[] => [ALL_LGAS, ...lgas.filter((l) => l !== ALL_LGAS)];
