"use client";

import { useState,type MouseEvent,type ReactNode } from "react";
import { BACKUP_DOWNLOAD_SIGNED_OUT,readBackupDownload } from "@/lib/backup-download";

/** Saves a backup only after all of it has arrived. Without JavaScript it stays an ordinary download link. */
export function BackupDownloadLink({href,className,children}:{href:string;className:string;children:ReactNode}){
  const[received,setReceived]=useState<number|null>(null),[error,setError]=useState("");
  const pending=received!==null;
  const download=async(event:MouseEvent)=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey)return;
    event.preventDefault();if(pending)return;
    setError("");setReceived(0);
    try{
      const{file,name}=await readBackupDownload(await fetch(href,{credentials:"same-origin",cache:"no-store"}),setReceived);
      const url=URL.createObjectURL(file),link=document.createElement("a");
      link.href=url;link.download=name;link.click();
      setTimeout(()=>URL.revokeObjectURL(url),60_000);
    }catch(cause){setError(cause instanceof TypeError?"FlyTally could not be reached. Check your connection and try again.":cause instanceof Error?cause.message:"The backup could not be downloaded.")}
    finally{setReceived(null)}
  };
  return <><a className={className} href={href} onClick={download} aria-disabled={pending||undefined} aria-busy={pending||undefined} data-loading={pending?"true":undefined}>{pending?`Downloading…${received>=1024*1024?` ${(received/1024/1024).toFixed(0)} MB`:""}`:children}</a>{error?<p className="form-error" role="alert">{error}</p>:null}
    {error&&error!==BACKUP_DOWNLOAD_SIGNED_OUT?<div className="backup-download-fallback"><a className="secondary-link" href={href} download>Download directly instead</a><small className="muted">Then check the file with “Check an existing FlyTally backup” before you rely on it.</small></div>:null}</>;
}
