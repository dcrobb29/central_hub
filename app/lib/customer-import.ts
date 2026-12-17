import { EMPTY_CUSTOMER, type CustomerDraft } from "./customer-fields";

export type CustomerImportSheetRow = { sourceRow: number; values: string[] };
export type CustomerImportSheet = { name: string; rows: CustomerImportSheetRow[] };
export type CustomerImportMapping = Partial<Record<keyof CustomerDraft, number>>;

const HEADER_ALIASES: Record<keyof CustomerDraft, string[]> = {
  firstName: ["firstname", "firstcontactname", "contactfirstname", "givenname", "forename"],
  lastName: ["lastname", "contactlastname", "surname", "familyname"],
  companyName: ["company", "companyname", "business", "businessname", "organization", "organizationname"],
  email: ["email", "emailaddress", "contactemail"],
  phone: ["phone", "phonenumber", "telephone", "mobile", "mobilephone"],
  billingAddressLine1: ["billingaddressline1", "billingaddress1", "billtoaddress1", "billtoaddressline1"],
  billingAddressLine2: ["billingaddressline2", "billingaddress2", "billtoaddress2", "billtoaddressline2"],
  billingAddressCity: ["billingcity", "billingaddresscity", "billtocity"],
  billingAddressState: ["billingstate", "billingregion", "billingaddressstate", "billtostate"],
  billingAddressZip: ["billingzip", "billingzipcode", "billingpostalcode", "billingaddresszip", "billtozip"],
  shippingAddressLine1: ["shippingaddressline1", "shippingaddress1", "shiptoaddress1", "shiptoaddressline1"],
  shippingAddressLine2: ["shippingaddressline2", "shippingaddress2", "shiptoaddress2", "shiptoaddressline2"],
  shippingAddressCity: ["shippingcity", "shippingaddresscity", "shiptocity"],
  shippingAddressState: ["shippingstate", "shippingregion", "shippingaddressstate", "shiptostate"],
  shippingAddressZip: ["shippingzip", "shippingzipcode", "shippingpostalcode", "shippingaddresszip", "shiptozip"],
};

function normalizedHeader(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
}

export function inferCustomerImportMapping(headers: string[]): CustomerImportMapping {
  const mapping: CustomerImportMapping = {};
  const usedColumns = new Set<number>();
  const fields = Object.keys(EMPTY_CUSTOMER) as (keyof CustomerDraft)[];
  for (const field of fields) {
    const aliases = new Set([normalizedHeader(field), ...HEADER_ALIASES[field]]);
    const column = headers.findIndex((header, index) => !usedColumns.has(index) && aliases.has(normalizedHeader(header)));
    if (column !== -1) {
      mapping[field] = column;
      usedColumns.add(column);
    }
  }
  return mapping;
}

export function mapCustomerImportRow(values: string[], mapping: CustomerImportMapping): CustomerDraft {
  const draft = { ...EMPTY_CUSTOMER };
  for (const [field, column] of Object.entries(mapping) as Array<[keyof CustomerDraft, number]>) {
    draft[field] = values[column] ?? "";
  }
  return draft;
}
