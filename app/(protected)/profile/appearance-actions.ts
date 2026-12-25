"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { updatePreferences } from "@/lib/data/user-preferences";
import { normalizeAppearance } from "@/lib/ui-preferences";

export async function saveAppearance(formData:FormData){
  const{userId}=await requireUser(),appearance=normalizeAppearance(formData.get("appearance"));
  await updatePreferences(userId,preferences=>({...preferences,appearance}));
  revalidatePath("/profile");revalidatePath("/dashboard");revalidatePath("/map");
}
