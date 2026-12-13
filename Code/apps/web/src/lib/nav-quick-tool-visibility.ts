export function isNavQuickToolVisible(key: string, adminBlockPower: boolean, isAdmin = false): boolean {
  if (key === 'admin-swarm-archive') return isAdmin
  return key !== 'admin-users' || adminBlockPower
}
