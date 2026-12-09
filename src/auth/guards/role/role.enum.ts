import {
  ADMIN,
  CLIENT,
  ORGANIZATION,
  SUPER_ADMIN,
  SUPPLIER,
  TESTER,
} from 'src/base/constants';

export enum Role {
  // 10
  super_admin = SUPER_ADMIN,
  // 20
  client = CLIENT,
  // 30
  organization = ORGANIZATION,
  // 40
  admin = ADMIN,
  // 50
  tester = TESTER,
  // 60 — v1.5.0 №7
  supplier = SUPPLIER,
}
export const Admins = [Role.super_admin, Role.admin, Role.tester];
