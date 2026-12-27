"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { updatePreferences } from "@/lib/data/user-preferences";
import { dashboardLayoutFromValue } from "@/lib/dashboard-widgets";

export type DashboardSaveState={ok:boolean;message:string};

export async function saveDashboardLayout(_previous:DashboardSaveState,formData:FormData):Promise<DashboardSaveState>{
  const{userId}=await requireUser(),raw=String(formData.get("layout")??"");
  if(!raw||raw.length>20000)return{ok:false,message:"Dashboard layout is invalid."};
  let requested:unknown;
  try{requested=JSON.parse(raw)}catch{return{ok:false,message:"Dashboard layout is invalid."}}
  if(!Array.isArray(requested))return{ok:false,message:"Dashboard layout is invalid."};
  const layout=dashboardLayoutFromValue(requested);
  if(!layout.some(item=>item.enabled))return{ok:false,message:"Keep at least one widget visible."};
  await updatePreferences(userId,preferences=>({...preferences,dashboard_widgets:layout}));
  revalidatePath("/dashboard");
  return{ok:true,message:"Dashboard saved."};
}
