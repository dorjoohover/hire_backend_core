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
import { Admins, Role } from './role.enum';
import { IS_PUBLIC_KEY } from '../jwt/jwt-auth-guard';
import { Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assertNotLinked, assertSupplierScope, isContentWrite, SUPPLIER_KEY, SupplierKind } from './supplier-scope';
import { isSupplierEnv } from 'src/base/supplier-env';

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

    const kind = this.reflector.get<SupplierKind>(SUPPLIER_KEY, context.getHandler());
    // v1.5.0 №7: нийлүүлэгч — зөвхөн @SupplierScope route, зөвхөн өөрийн тест. Бусад нь доорх @Roles-оор хаагдана.
    if (+userRole === Role.supplier && kind) {
      // Prod-д нийлүүлэгч тест зохиохгүй (зөвхөн самбар) — нийлүүлэгчийн орчинд л.
      if (!isSupplierEnv()) throw new ForbiddenException('Тестээ нийлүүлэгчийн орчинд засна.');
      if (this.ds) return assertSupplierScope(this.ds, kind, request).then(() => true);
    }
    // Prod: нийлүүлэгчийн орчноос ирсэн тестийн агуулгыг admin ч энд засахгүй («Prod-д шинэчлэх»-ээр л).
    if (
      kind &&
      this.ds &&
      !isSupplierEnv() &&
      Admins.includes(+userRole) &&
      isContentWrite(kind, request)
    ) {
      return assertNotLinked(this.ds, kind, request).then(() => this.byRole(context, user));
    }
    return this.byRole(context, user);
  }

  private byRole(context: ExecutionContext, user: any): boolean {
    const userRole = user.role;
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
