import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { AppLogger } from '../base/logger';
import { ErrorLogService } from 'src/app/error-logs/error-log.service';
import { Request } from 'express';
import { FileErrorLogService } from 'src/base/error-log.service';
const logger = new AppLogger();

/** HttpException → өөрийн код; body-parser (http-errors, expose=true) → 413 хэт том / 400 буруу JSON; бусад → 500. */
export const httpStatusOf = (e: unknown): number => {
  if (e instanceof HttpException) return e.getStatus();
  const h = e as { status?: number; expose?: boolean };
  return h?.expose && Number.isInteger(h.status)
    ? h.status
    : HttpStatus.INTERNAL_SERVER_ERROR;
};

@Catch(Error)
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly errorLogService: ErrorLogService,
    private readonly fileLog: FileErrorLogService,
  ) {}

  async catch(exception: Error, host: ArgumentsHost) {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();
    let message;
    try {
      message = 'Internal server error';
      const request = ctx.getRequest<Request>();
      const clientIp = request.ip || '';
      const status = httpStatusOf(exception);

      console.log(exception.message)
      if (exception instanceof Error) {
        message = exception.message;
      }
        if (message != 'Forbidden resource' && status != 404 && status != 400) {
          await this.fileLog.log({
            ts: new Date().toISOString(),
            status,
            message,
            name: exception.name,
            stack: exception.stack,
            method: (request as any)?.method,
            url: (request as any)?.url,
            ip: (request as any)?.ip ?? '',
            user: (request as any)?.user ?? undefined,
          });
        }
      // await this.errorLogService.logError(
      //   exception,
      //   message,
      //   status,
      //   clientIp,
      //   request,
      // );
      logger.error({
        message: message,
        event: exception.name,
        client: ctx.getRequest()?.user,
        stack: exception.stack,
        url: request.url,
      });
    } catch (error) {
      console.log(error);
    }

    const httpStatus = httpStatusOf(exception);

    const responseBody = {
      succeed: false,
      message: exception.message || 'Системийн алдаа',
      statusCode: httpStatus,
    };

    httpAdapter.reply(ctx.getResponse(), responseBody, httpStatus);
  }
}
