-- A person is in a company once, with one role.
--
-- Better Auth's table allowed the same person to be saved twice in the same
-- company, for example once as a member and once as an admin. The server
-- reads the role from this table on every request, so two rows would make
-- that role a matter of luck. This index makes a second row impossible.
create unique index "member_organizationId_userId_uidx" on "member" ("organizationId", "userId");
