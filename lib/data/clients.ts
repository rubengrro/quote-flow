import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { db } from "../db";
import { clients, type Client } from "../db/schema";
import { looksLikeEmail, readField, type Parsed } from "../form-state";

const MAX_NAME = 120;
const MAX_COMPANY = 120;

export type ClientInput = {
  name: string;
  company: string | null;
  contactEmail: string | null;
};

/**
 * Validates an untrusted submission. Nothing here decides ownership — the workspace is
 * supplied by the caller from `requireWorkspace()`, never by the form.
 */
export function parseClientInput(formData: FormData): Parsed<ClientInput> {
  const name = readField(formData, "name");
  const company = readField(formData, "company");
  const contactEmail = readField(formData, "contactEmail");

  const fieldErrors: Record<string, string> = {};

  if (!name) fieldErrors.name = "Name is required.";
  else if (name.length > MAX_NAME) fieldErrors.name = `Name must be ${MAX_NAME} characters or fewer.`;

  if (company.length > MAX_COMPANY) {
    fieldErrors.company = `Company must be ${MAX_COMPANY} characters or fewer.`;
  }

  if (contactEmail && !looksLikeEmail(contactEmail)) {
    fieldErrors.contactEmail = "Enter a valid email address.";
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return {
    ok: true,
    value: {
      name,
      company: company || null,
      contactEmail: contactEmail || null,
    },
  };
}

export async function listClients(workspaceId: string): Promise<Client[]> {
  return db
    .select()
    .from(clients)
    .where(eq(clients.workspaceId, workspaceId))
    .orderBy(asc(clients.name));
}

/** Returns null for a client in another workspace — indistinguishable from one that does not exist. */
export async function getClient(workspaceId: string, clientId: string): Promise<Client | null> {
  const client = (
    await db
      .select()
      .from(clients)
      .where(and(eq(clients.workspaceId, workspaceId), eq(clients.id, clientId)))
      .limit(1)
  ).at(0);

  return client ?? null;
}

export async function createClient(workspaceId: string, input: ClientInput): Promise<Client> {
  const client: Client = {
    id: randomUUID(),
    workspaceId,
    name: input.name,
    company: input.company,
    contactEmail: input.contactEmail,
    createdAt: new Date(),
  };

  await db.insert(clients).values(client);
  return client;
}
