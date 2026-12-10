// Role-based permissions. The server is the only place these are evaluated.
export const ROLES = ['admin', 'manager', 'member', 'viewer'];

export const ROLE_LABELS = {
  admin: 'Company Administrator',
  manager: 'Document Manager',
  member: 'Member',
  viewer: 'Read-only',
};

const PERMS = {
  admin: [
    'docs.read', 'docs.download', 'docs.upload', 'docs.manage.any',
    'chat.use', 'members.directory', 'members.invite', 'org.manage', 'audit.read', 'insights.read',
  ],
  manager: ['docs.read', 'docs.download', 'docs.upload', 'docs.manage.own', 'chat.use', 'members.directory', 'members.invite'],
  member: ['docs.read', 'docs.download', 'chat.use'],
  viewer: ['docs.read', 'chat.use'],
};

export const permissionsFor = (role) => PERMS[role] || [];
export const can = (role, perm) => permissionsFor(role).includes(perm);

// Roles whose invitations need an administrator's approval before a usable code exists.
export const ELEVATED_ROLES = ['admin', 'manager'];
