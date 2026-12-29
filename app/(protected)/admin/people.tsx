"use client";

import {useRef,useState,type ReactNode} from "react";
import Link from "next/link";
import {PendingActionButton} from "@/components/pending-action-button";
import {SetPasswordForm} from "./account-forms";
import {changeRole,toggleUser} from "./actions";

type Account={
  id:string; email:string; name:string; active:boolean; role:string;
  current:boolean; lastLogin:string; flights:number; tracks:number;
};

export function ConfirmAction({action,message,children}:{action:(data:FormData)=>Promise<void>;message:string;children:ReactNode}){
  return <form action={action} onSubmit={event=>{if(!window.confirm(message))event.preventDefault()}}>{children}</form>;
}

function ManageAccount({user}:{user:Account}){
  const dialog=useRef<HTMLDialogElement>(null);
  if(user.current)return <Link className="ft-manage" href="/profile">My profile</Link>;
  const toggle=user.active?"Deactivate":"Activate";
  return <>
    <button className="ft-text" aria-label={`Manage ${user.email}`} aria-haspopup="dialog" onClick={()=>dialog.current?.showModal()}>Manage</button>
    <dialog ref={dialog} className="ft-sheet ft-account" aria-label={`Manage ${user.email}`}>
      <div>
        <header><h2>{user.name}</h2><button aria-label="Close" onClick={()=>dialog.current?.close()}>×</button></header>
        <p>{user.email}</p>
        <h3>Account role</h3>
        <ConfirmAction action={changeRole} message={`Change access permissions for ${user.email}?`}>
          <input type="hidden" name="id" value={user.id}/>
          <select key={user.role} aria-label="Role" name="role" defaultValue={user.role}><option value="user">User</option><option value="admin">Admin</option></select>
          <PendingActionButton className="secondary-button" pendingLabel="Saving…">Save</PendingActionButton>
        </ConfirmAction>
        <h3>Reset password</h3>
        <SetPasswordForm id={user.id} name={user.name}/>
        <h3>Account access · {user.active?"Active":"Inactive"}</h3>
        <ConfirmAction action={toggleUser} message={`${toggle} ${user.email}?${user.active?" Existing sessions will end.":""}`}>
          <input type="hidden" name="id" value={user.id}/>
          <PendingActionButton className={user.active?"danger-button":"secondary-button"} pendingLabel="Updating…">{toggle} account</PendingActionButton>
        </ConfirmAction>
      </div>
    </dialog>
  </>;
}

export function AdminPeople({users}:{users:Account[]}){
  const [query,setQuery]=useState(""),[status,setStatus]=useState("all");
  const matches=users.filter(user=>
    (status==="all"||(status==="admins"?user.role==="admin":user.active===(status==="active")))&&
    (user.name+" "+user.email).toLowerCase().includes(query.trim().toLowerCase())
  );
  return <section className="ft-people" aria-label="User accounts">
    <div className="ft-filters">
      <input type="search" aria-label="Find a user" placeholder="Search by name or email" value={query} onChange={event=>setQuery(event.target.value)}/>
      <select aria-label="Filter users" value={status} onChange={event=>setStatus(event.target.value)}>
        <option value="all">All accounts</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="admins">Admins</option>
      </select>
      <output>{matches.length} of {users.length}</output>
    </div>
    <div className="table-scroll">
      <table><thead><tr><th>User</th><th>Role</th><th>Flights / GPS</th><th>Last sign-in</th><th>Status</th><th>Access</th></tr></thead>
        <tbody>{matches.map(user=><tr key={user.id}>
          <td><strong>{user.name}</strong>{user.email!==user.name&&<small>{user.email}</small>}</td>
          <td>{user.role}</td><td data-label="Flights / GPS">{user.flights} / {user.tracks}</td>
          <td data-label="Last sign-in">{user.lastLogin}</td>
          <td data-active={user.active}>{user.active?"Active":"Inactive"}</td>
          <td><ManageAccount user={user}/></td>
        </tr>)}</tbody>
      </table>
    </div>
    {!matches.length&&<p role="status">No matching accounts.</p>}
  </section>;
}
