"use server";

import { revalidatePath } from "next/cache";

import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/lib/data/notifications";
import { requireWorkspace } from "@/lib/data/workspace";
import { readField } from "@/lib/form-state";

/**
 * Reading is the only thing a freelancer does to a notification.
 *
 * Both actions resolve the workspace themselves and scope every write to it, so a submitted id
 * from another workspace updates nothing and reveals nothing about whether it exists. Neither
 * touches a deal, a quote, or a contract: read state belongs to the notification alone.
 */
export async function markNotificationReadAction(formData: FormData): Promise<void> {
  const workspace = await requireWorkspace();

  await markNotificationRead(workspace.id, readField(formData, "notificationId"));
  revalidatePath("/notifications");
}

export async function markAllNotificationsReadAction(): Promise<void> {
  const workspace = await requireWorkspace();

  await markAllNotificationsRead(workspace.id);
  revalidatePath("/notifications");
}
