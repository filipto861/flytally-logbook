/** The rules for a newly chosen password, the same in join, reset and change. Never trims. */
export function newPasswordError(password:string,confirm:string):string|undefined{
  if(password.length<12)return"Use at least 12 characters for your password.";
  if(password.length>128)return"Use at most 128 characters for your password.";
  if(password!==password.trim())return"Your password cannot start or end with a space.";
  if(password!==confirm)return"Passwords do not match.";
}
