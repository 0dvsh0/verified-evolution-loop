export interface User {
  id: string;
  isAdmin: boolean;
}

export function requireAdmin(user: User): true {
  if (!user.isAdmin) throw new Error("admin required");
  return true;
}

export function canView(user: User): boolean {
  return user.isAdmin;
}
