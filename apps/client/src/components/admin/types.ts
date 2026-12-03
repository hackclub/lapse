export type AdminFieldKind = "string" | "number" | "date" | "enum" | "boolean";

export type AdminFieldDef = {
  label: string;
  kind: AdminFieldKind;
  sortable?: boolean;
  editable?: boolean;
  enumValues?: readonly string[];
};

export type AdminRecord = Record<string, unknown>;

/** The ease-out every admin transition shares: quick to respond, long to settle. */
export const ADMIN_EASE = [0.23, 1, 0.32, 1] as const;
