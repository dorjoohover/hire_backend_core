import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { hasPermission, Permission, PERM_KEY } from './permissions';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from './role.decorator';
import { Role } from './role.enum';
import { IS_PUBLIC_KEY } from '../jwt/jwt-auth-guard';
import { Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assertSupplierScope, SUPPLIER_KEY, SupplierKind } from './supplier-scope';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    @Optional() private ds?: DataSource,
  ) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // ✅ Public route → бүрэн skip
    const request = context.switchToHttp().getRequest();
    if (isPublic) {
      return true;
    }

    const user = request.user;

    if (!user) {
      throw new UnauthorizedException();
    }

    const userRole = user.role;

    // ✅ App-based rules
    // if (
    //   user.app === 'app' &&
    //   [
    //     Role.admin,
    //     Role.client,
    //     Role.super_admin,
    //     Role.organization,
    //     Role.tester,
    //   ].includes(userRole)
    // ) {
    //   return true;
    // }
    // ✅ @Perm() — admin / tester-ийн нарийн эрх (v1.5.0, permissions.ts). Role шалгалтаас өмнө:
    // доорх "return true" салбаруудаас аль ч замаар алгасагдахгүй.
    const perm = this.reflector.getAllAndOverride<Permission>(PERM_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!hasPermission(user, perm, [Role.admin, Role.tester])) {
      throw new ForbiddenException(`Энэ үйлдэлд эрх хүрэлцэхгүй (${perm}).`);
    }

    // v1.5.0 №7: нийлүүлэгч — зөвхөн @SupplierScope route, зөвхөн өөрийн тест. Бусад нь доорх @Roles-оор хаагдана.
    if (+userRole === Role.supplier) {
      const kind = this.reflector.get<SupplierKind>(SUPPLIER_KEY, context.getHandler());
      if (kind && this.ds) return assertSupplierScope(this.ds, kind, request).then(() => true);
    }

    if (
      user.app === 'admin' &&
      [Role.super_admin, Role.admin, Role.tester].includes(userRole)
    ) {
      return true;
    }

    // ✅ @Roles() decorator
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    return requiredRoles.includes(userRole);
  }
}
