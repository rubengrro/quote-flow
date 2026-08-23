import "server-only";

import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import { db } from "../db";
import { contractTemplates, type ContractTemplate } from "../db/schema";
import { readField, type Parsed } from "../form-state";
import { parseContractDraftInput, type ContractDraftInput } from "./contracts";

const MAX_NAME = 120;

export type ContractTemplateInput = {
  name: string;
  /** The client-facing content this template proposes, in a contract version's own shape. */
  content: ContractDraftInput;
};

export type ContractTemplateRefusal = "unknown-template";

export type ContractTemplateMutation =
  | { ok: true }
  | { ok: false; reason: ContractTemplateRefusal };

/**
 * Validates an untrusted submission.
 *
 * The client-facing half is parsed by the contract's own `parseContractDraftInput`, so a
 * template's title and body are validated by exactly the rules that will govern them once they
 * are copied onto a version — including the empty-body-is-allowed rule, since a template may be
 * saved while it is still being written.
 *
 * A template declares no currency, no client, and no amounts: a contract's commercial value lives
 * on the accepted quote version it formalizes, and nothing here may speak for that.
 */
export function parseContractTemplateInput(formData: FormData): Parsed<ContractTemplateInput> {
  const name = readField(formData, "name");
  const content = parseContractDraftInput(formData);

  const fieldErrors: Record<string, string> = content.ok ? {} : { ...content.fieldErrors };

  if (!name) fieldErrors.name = "Name is required.";
  else if (name.length > MAX_NAME) fieldErrors.name = `Name must be ${MAX_NAME} characters or fewer.`;

  if (!content.ok || Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

  return { ok: true, value: { name, content: content.value } };
}

export async function listContractTemplates(workspaceId: string): Promise<ContractTemplate[]> {
  return db
    .select()
    .from(contractTemplates)
    .where(eq(contractTemplates.workspaceId, workspaceId))
    .orderBy(asc(contractTemplates.name));
}

/** Returns null for a template in another workspace — indistinguishable from one that is gone. */
export async function getContractTemplate(
  workspaceId: string,
  templateId: string,
): Promise<ContractTemplate | null> {
  const row = (
    await db
      .select()
      .from(contractTemplates)
      .where(
        and(
          eq(contractTemplates.workspaceId, workspaceId),
          eq(contractTemplates.id, templateId),
        ),
      )
      .limit(1)
  ).at(0);

  return row ?? null;
}

export async function createContractTemplate(
  workspaceId: string,
  input: ContractTemplateInput,
): Promise<ContractTemplate> {
  const template: ContractTemplate = {
    id: randomUUID(),
    workspaceId,
    name: input.name,
    title: input.content.title,
    body: input.content.body,
    createdAt: new Date(),
  };

  await db.insert(contractTemplates).values(template);
  return template;
}

/**
 * Edits the template, and only that.
 *
 * Contracts drafted from it hold their own title and body, so nothing written here can reach one —
 * draft, sent, or signed.
 */
export async function updateContractTemplate(
  workspaceId: string,
  templateId: string,
  input: ContractTemplateInput,
): Promise<ContractTemplateMutation> {
  const existing = await getContractTemplate(workspaceId, templateId);
  if (!existing) return { ok: false, reason: "unknown-template" };

  await db
    .update(contractTemplates)
    .set({ name: input.name, title: input.content.title, body: input.content.body })
    .where(
      and(eq(contractTemplates.workspaceId, workspaceId), eq(contractTemplates.id, templateId)),
    );

  return { ok: true };
}

/**
 * Removes the template.
 *
 * A real delete: no contract refers to a template, so there is nothing to leave dangling and no
 * agreement to invalidate.
 */
export async function deleteContractTemplate(
  workspaceId: string,
  templateId: string,
): Promise<ContractTemplateMutation> {
  const existing = await getContractTemplate(workspaceId, templateId);
  if (!existing) return { ok: false, reason: "unknown-template" };

  await db
    .delete(contractTemplates)
    .where(
      and(eq(contractTemplates.workspaceId, workspaceId), eq(contractTemplates.id, templateId)),
    );

  return { ok: true };
}
