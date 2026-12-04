/** Calendar dates are formatted without passing through a local time zone. */
export function formatCivilDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;
}

function editableDate(iso: string): string {
  // Preserve dates outside the range represented by short years on resubmit.
  return !iso.startsWith("20")
    ? iso.split("-").reverse().join("/")
    : formatCivilDate(iso);
}

export function civilDateInput(iso?: string) {
  return {
    type: "text",
    inputMode: "numeric" as const,
    placeholder: "DD/MM/AA",
    title: "Ingresá día, mes y año. Ejemplo: 03/12/26.",
    pattern: "(?:[0-9]{2}/[0-9]{2}/(?:[0-9]{2}|[0-9]{4})|[0-9]{6}|[0-9]{8})",
    maxLength: 10,
    required: true,
    defaultValue: iso ? editableDate(iso) : "",
    onBlur: ({ currentTarget }: { currentTarget: HTMLInputElement }) => {
      if (!currentTarget.value) return;
      try {
        currentTarget.value = editableDate(parseCivilDate(currentTarget.value));
      } catch { /* Preserve invalid input so it can be corrected. */ }
    },
  };
}

export function parseCivilDate(
  value: string,
  { min, max }: { min?: string; max?: string } = {},
): string {
  const parts = /^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/.exec(value)
    ?? /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(value);
  if (!parts) throw new Error("Ingresá la fecha en formato DD/MM/AA.");
  const [, day, month, year = ""] = parts;
  const yearValue = year.length === 2 ? "20" + year : year;
  const iso = `${yearValue}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (yearValue === "0000" || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new Error("Ingresá una fecha válida en formato DD/MM/AA.");
  }
  if (min && iso < min) throw new Error(`La fecha debe ser desde el ${editableDate(min)}.`);
  if (max && iso > max) throw new Error(`La fecha debe ser hasta el ${editableDate(max)}.`);
  return iso;
}
