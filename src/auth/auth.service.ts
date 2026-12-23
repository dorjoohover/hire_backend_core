import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { UserService } from 'src/app/user/user.service';
import { LoginUserDto } from './auth.dto';
import { CreateUserDto } from 'src/app/user/dto/create-user.dto';
import { CLIENT, ORGANIZATION } from 'src/base/constants';
import { jwtConstants } from './constants';
import { Role } from './guards/role/role.enum';
import { P } from 'src/base/const/app.const';
import { isSupplierEnv } from 'src/base/supplier-env';

@Injectable()
export class AuthService {
  constructor(
    private usersService: UserService,
    private jwtService: JwtService,
  ) {}

  async validateUser(username: string, pass: string): Promise<any> {
    const user = await this.usersService.getUser(username, true);
    if (user == null || !user) return -1;
    if (!pass || pass == '')
      throw new HttpException('Нууц үг оруулаагүй байна.', 500);
    if (!user.password || user.password == null)
      throw new HttpException('Google хаягаар нэвтэрнэ үү', 500);
    const isMatch = await bcrypt.compare(pass, user.password);
    if (user && isMatch == true) {
      const { password, forget, ...result } = user;
      return result;
    }
    return 0;
  }

  async forceLogin(
    email: string,
    phone: string,
    lastname: string,
    firstname: string,
  ) {
    let user = await this.usersService.getUser(email);
    if (!user) {
      try {
        user = await this.usersService.addUser({
          email: email,
          emailVerified: true,
          firstname: firstname,
          lastname: lastname,
          phone: phone,
          role: Role.client,
        });
      } catch (error) {
        // Race condition: two near-simultaneous requests for the same
        // brand-new email both passed the getUser() check above (both saw
        // "not found") and both tried to insert. Postgres' unique
        // constraint on users.email rejects the loser with a 23505 error.
        // Re-fetch the row the winner just created instead of crashing --
        // this was observed repeatedly in production as
        // "updateByCode алдаа: QueryFailedError: duplicate key value
        // violates unique constraint" happening in pairs across replicas.
        if (error?.code === '23505') {
          user = await this.usersService.getUser(email);
        }
        if (!user) throw error;
      }
    }
    const token = await this.generateToken(user);
    return {
      token,
      user,
    };
  }

  async login(user: LoginUserDto) {
    let result;
    let res = await this.usersService.getUser(user.email);
    if (!res) res = await this.usersService.getUser(user.registerNumber);
    if (res?.role == ORGANIZATION && user.isOrg == 'false') {
      throw new HttpException('Байгууллагаар нэвтэрнэ үү', 202);
    }
    if (res?.role == CLIENT && user.isOrg == 'true') {
      throw new HttpException('Шалгуулагчаар нэвтэрнэ үү', 202);
    }
    if (res && !res.emailVerified) {
      await this.usersService.sendConfirmMail(res.email);
      throw new HttpException(
        'И-мэйл хаягаа баталгаажуулна уу. Танд баталгаажуулах мэйл илгээлээ.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (!user.password) {
      if (!user.name && !user.profile)
        throw new UnauthorizedException('Хэрэглэгч олдсонгүй.');
      if (!res) {
        result = await this.usersService.addUser({
          lastname: '',
          firstname: user.name,
          email: user.email.toLowerCase(),
          profile: user.profile,
          emailVerified: true,
        });
      } else {
        result = {
          id: res.id,
          firstname: res?.firstname,
          lastname: res?.lastname,
          role: res.role,
          email: res.email.toLowerCase(),
          organizationName: res?.organizationName,
          organizationRegisterNumber: res?.organizationRegisterNumber,
          organizationPhone: res?.organizationPhone,
          position: res?.position,
          phone: res?.phone,
          profile: res?.profile,
          emailVerified: res.emailVerified,
        };
      }
    } else {
      result = await this.validateUser(user.email, user.password);

      if (result == -1) {
        result = await this.validateUser(user.registerNumber, user.password);
      }
      if (result == 0)
        throw new HttpException('Нууц үг буруу байна.', HttpStatus.BAD_REQUEST);
      if (result == -1)
        throw new HttpException(
          'Бүртгэлгүй хэрэглэгч байна.',
          HttpStatus.UNAUTHORIZED,
        );
    }
    const token = await this.generateToken(result);
    return {
      accessToken: token,
      user: result,
      supplierEnv: isSupplierEnv(), // admin: prod-д нийлүүлэгчид засах товч харуулахгүй
    };
  }

  async generateToken(result) {
    return this.jwtService.sign({
      result,
    });
  }

  async register(user: CreateUserDto) {
    const res = await this.usersService.getUser(user.email);
    if (res) {
      throw new HttpException(
        'Бүртгэлтэй хэрэглэгч байна.',
        HttpStatus.CONFLICT,
      );
    }
    await this.usersService.addUser({
      ...user,
    });
  }
}
