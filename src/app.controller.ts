import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Request,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { AppService } from './app.service';
import {
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiBearerAuth,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from './auth/guards/jwt/jwt-auth-guard';
import { RateLimit } from './auth/guards/rate-limit/rate-limit.guard';
import { BaseService } from './base/base.service';
import { AuthService } from './auth/auth.service';
import {
  LoginBasicDto,
  LoginGoogleDto,
  LoginOrgDto,
  LoginUserDto,
} from './auth/auth.dto';
import {
  CreateUserDto,
  OrganizationExampleDto,
  UserExampleDto,
} from './app/user/dto/create-user.dto';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { FileService } from './file.service';
import { sendResolvedFile } from './utils/send-resolved-file';
import type { Response } from 'express';
import { ADMIN } from './base/constants';
import { ADMINS } from './auth/guards/role/role.decorator';
@ApiTags('Main')
@ApiBearerAuth('access-token')
@Controller()
export class AppController extends BaseService {
  constructor(
    private readonly fileService: FileService,
    private readonly authService: AuthService,
  ) {
    super();
  }
  @Public()
  @RateLimit({ name: 'login', limit: 10, windowSec: 900, key: (r) => r.body?.email || r.body?.registerNumber })
  @Post('login')
  @ApiOperation({
    summary: 'basic login , google login, google authaar burguulne',
  })
  @ApiResponse({
    description: 'payload der ni access-token bolon useriin medeelel',
    status: 200,
  })
  @ApiBody({
    type: LoginUserDto,
    examples: {
      a: {
        summary: 'Basic',
        value: LoginBasicDto,
      },
      b: {
        summary: 'Google',
        value: LoginGoogleDto,
      },
      c: {
        summary: 'Organization',
        value: LoginOrgDto,
      },
    },
  })
  async login(@Body() dto: LoginUserDto) {
    return await this.authService.login(dto);
  }
  @Public()
  @ApiOperation({
    summary: 'basic register hiine butsaad utga der token ochino',
  })
  @ApiBody({
    type: CreateUserDto,
    examples: {
      a: {
        summary: 'Хэрэглэгч',
        value: UserExampleDto,
      },
      b: {
        summary: 'Байгууллага',
        value: OrganizationExampleDto,
      },
    },
  })
  @ApiCreatedResponse({
    description: 'payload der ni access-token bolon useriin medeelel',
  })
  @ApiConflictResponse({ description: 'Бүртгэлтэй хэрэглэгч' })
  @RateLimit({ name: 'register', limit: 5, windowSec: 3600, key: (r) => r.body?.email })
  @Post('register')
  async register(@Body() dto: CreateUserDto) {
    try {
      return await this.authService.register(dto);
    } catch (error) {
      return {
        success: false,
        message: error.message,
        status: error.status,
      };
    }
  }

  @ADMINS()
  @ApiOperation({ summary: 'Upload multiple files to S3 and local' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'string',
            format: 'binary',
          },
        },
      },
    },
  })
  // 2026-10-06: `purpose` (form талбар эсвэл ?purpose=) — R2 дээр зориулалтаар ангилна
  // (question, answer-option, assessment, blog, avatar, ...; байхгүй бол misc). Хариу хэвээр
  // `{ files: [id] }`. MEDIA_INLINE_MAX_MB-аас том (видео) → POST /media/presign.
  @Post('upload')
  @UseInterceptors(
    FilesInterceptor('files', 8, {
      storage: memoryStorage(),
      limits: { fileSize: Number(process.env.MEDIA_INLINE_MAX_MB || 25) * 1024 * 1024 },
    }),
  )
  async multiFileUploadS3(
    @UploadedFiles() files: Express.Multer.File[],
    @Body('purpose') bodyPurpose?: string,
    @Query('purpose') queryPurpose?: string,
    @Request() req?: any,
  ) {
    const urls = await this.fileService.processMultipleImages(files, undefined, undefined, undefined, {
      purpose: bodyPurpose || queryPurpose,
      ownerId: req?.user?.id ?? null,
    });
    return { files: urls };
  }
  @Get('/pdown') getPdown() {
    return { ok: true };
  }
  @Public()
  @Get('/file/:file')
  @ApiParam({ name: 'file' })
  async getFile(@Param('file') filename: string, @Res() res: Response) {
    // R2-д бүртгэлтэй (media_object) бол CDN руу 302, үгүй бол локал файл.
    return sendResolvedFile(this.fileService, filename, res);
  }

  // @Public()
  // @Get('/files/fix_filename')
  // async fix_filename() {
  //   return await this.fileService.massRenameWithReportPrefix();
  // }
}
