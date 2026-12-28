import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Db, In, Like, Raw, Repository } from 'typeorm';
import { UserEntity } from './entities/user.entity';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { Role } from 'src/auth/guards/role/role.enum';
import { PaginationDto } from 'src/base/decorator/pagination';

@Injectable()
export class UserDao {
  private _db: Repository<UserEntity>;

  constructor(private dataSource: DataSource) {
    this._db = this.dataSource.getRepository(UserEntity);
  }
  /**
   * №5: шинэ тестийн мэдэгдлийн хүлээн авагчид — татгалзаагүй, сонгосон role-той. И-мэйл: баталгаажсан хаягтай
   * (bounce-оос сэргийлнэ); SMS: 8 оронтой утастай. `countOnly` → зөвхөн тоо.
   */
  announceRecipients = async (roles: number[], countOnly = false) => {
    const where = `role = ANY($1) AND NOT COALESCE("notifyOptOut", false)`;
    const emailWhere = `${where} AND COALESCE("emailVerified", false) AND email !~* '^[0-9+()\\s-]+@hire\\.mn$'`;
    const smsWhere = `${where} AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') ~ '^(976)?[0-9]{8}$'`;
    if (countOnly) {
      const [r] = await this.dataSource.query(
        `SELECT (SELECT count(*) FROM users WHERE ${emailWhere})::int AS email, (SELECT count(*) FROM users WHERE ${smsWhere})::int AS sms`,
        [roles],
      );
      return r as { email: number; sms: number };
    }
    const cols = `id, email, phone, firstname, "organizationName"`;
    return {
      email: await this.dataSource.query(`SELECT ${cols} FROM users WHERE ${emailWhere} ORDER BY id`, [roles]),
      sms: await this.dataSource.query(`SELECT ${cols} FROM users WHERE ${smsWhere} ORDER BY id`, [roles]),
    };
  };

  verify = async (data: string, isEmail: boolean, email: string) => {
    const body = !isEmail
      ? {
          phoneVerified: true,
        }
      : {
          emailVerified: true,
        };
    const b = !isEmail ? { phone: data, email: email } : { email: email };
    const res = await this._db.findOne({ where: b });
    if (!res)
      throw new HttpException(
        'Бүртгэлгүй хэрэглэгч байна.',
        HttpStatus.UNAUTHORIZED,
      );
    if (!res.emailVerified) await this._db.save({ ...res, ...body });
  };
  add = async (user: UserEntity) => {
    const res = this._db.create({
      ...user,
    });
    await this._db.save(res);
    return res;
  };
  public countUsers = async () => {
    const users = await this._db.count({
      where: {
        role: Role.client,
      },
    });
    const orgs = await this._db.count({
      where: {
        role: Role.organization,
      },
    });
    return {
      users,
      orgs,
    };
  };
  updateByEmail = async (dto: {
    email: string;
    password?: string;
    code?: string;
    clearForget?: boolean;
  }) => {
    const res = await this._db.findOne({ where: { email: dto.email } });
    if (!res) return;
    if (dto.password) await this._db.save({ ...res, password: dto.password });
    if (dto.code) await this._db.save({ ...res, forget: dto.code });
    // OTP-г нэг удаа ашигласны дараа хүчингүй болгоно (replay-аас сэргийлнэ).
    if (dto.clearForget) await this._db.save({ ...res, forget: null });
  };

  update = async (user: UpdateUserDto) => {
    const { id, ...d } = user;
    const res = await this._db.findOne({ where: { id: id } });
    const body = {
      ...d,
    };
    await this._db.save({
      ...res,
      ...body,
    });
    return res.id;
  };

  delete = async (id: number) => {
    const res = await this._db.delete(id);
    return res;
  };

  /**
   * №8: wallet-аас АТОМАР хасна (`UPDATE … WHERE wallet >= amount`). Хүрэлцэхгүй бол false, өөрчлөлтгүй.
   * (Өмнө нь JWT-д хадгалагдсан хуучин wallet-аар шалгаж, read-modify-write-аар хасдаг тул зэрэг
   * хүсэлтээр давхар зарцуулах боломжтой байсан.)
   */
  debitWallet = async (id: number, amount: number): Promise<boolean> => {
    if (!Number.isFinite(amount) || amount < 0) return false;
    if (amount === 0) return true;
    const r = await this._db
      .createQueryBuilder()
      .update(UserEntity)
      .set({ wallet: () => '"wallet" - :amt' })
      .setParameter('amt', amount)
      .where('id = :id AND "wallet" >= :amt', { id })
      .execute();
    return (r.affected ?? 0) > 0;
  };

  updateWallet = async (id: number, point: number) => {
    const user = await this._db.findOne({ where: { id: id } });
    user.wallet += point;
    const res = await this._db.save(user);
    return res;
  };

  getAll = async (pg: PaginationDto) => {
    const { page, limit, role, email, orgName, orgRegister, firstname, q } = pg;
    let where: any = {};

    if (role == 35) {
      where.role = In([Role.admin, Role.tester, Role.super_admin, Role.supplier]);
    } else if (role) {
      where.role = role;
    } else {
      where.role = Role.client;
    }

    if (email) {
      where.email = Raw((alias) => `LOWER(${alias}) LIKE LOWER(:email)`, {
        email: `%${email}%`,
      });
    }
    if (orgName) {
      where.organizationName = Raw(
        (alias) => `LOWER(${alias}) LIKE LOWER(:orgName)`,
        {
          orgName: `%${orgName}%`,
        },
      );
    }
    if (firstname) {
      where.firstname = Raw(
        (alias) => `LOWER(${alias}) LIKE LOWER(:firstname)`,
        {
          firstname: `%${firstname}%`,
        },
      );
    }

    if (orgRegister) {
      where.organizationRegisterNumber = orgRegister;
    }
    // Нэг талбараар бүгдээс нь: байгууллага, овог нэр, и-мэйл, утас.
    if (q?.trim()) {
      where.id = Raw(
        (alias) =>
          `${alias} IN (SELECT u.id FROM users u WHERE CONCAT_WS(' ', u."organizationName", u.lastname, u.firstname, u.email, u.phone) ILIKE :q)`,
        { q: `%${q.trim()}%` },
      );
    }
    const [data, count] = await this._db.findAndCount({
      where: where,
      // Эрэмбэгүй бол хуудас хооронд мөр давхардаж / алгасаж болно.
      order: { id: 'DESC' },
      take: limit,
      skip: (page - 1) * limit,
    });
    const total = await this._db.count({
      where: {
        role: role ?? Role.client,
      },
    });
    return { data, count, total };
  };
  get = async (id: any) => {
    return await this._db.findOne({
      where: [
        {
          id: id,
        },
      ],
    });
  };

  /** Batch: нэг query-аар олон хэрэглэгч авна */
  findByIds = async (ids: number[]) => {
    if (!ids.length) return [];
    return this._db.find({ where: { id: In(ids) } });
  };

  /** withSecrets: password / forget (select:false)-ийг нэмж авна — ЗӨВХӨН нэвтрэх / OTP шалгахад, хариунд бүү буцаа. */
  getByEmail = async (email: string, withSecrets = false) => {
    if (!email) return null;
    const where = isNaN(+email) ? { email } : { id: +email };
    if (!withSecrets) return this._db.findOne({ where });
    const qb = this._db.createQueryBuilder('u').addSelect(['u.password', 'u.forget']);
    return 'id' in where
      ? qb.where('u.id = :id', where).getOne()
      : qb.where('u.email = :email', where).getOne();
  };

  findByEmail = async (email: string): Promise<UserEntity | null> => {
    if (!email) return null;

    const res = await this._db.findOne({
      where: {
        email: email,
      },
    });
    return res;
  };

  getUserInfo = async (id: any) => {
    return this._db.findOne({
      select: ['id', 'email', 'role'],
      where: {
        id: id,
      },
    });
  };
}
