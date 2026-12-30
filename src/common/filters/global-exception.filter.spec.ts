import { ArgumentsHost, HttpStatus } from '@nestjs/common';
import { GlobalExceptionFilter } from './global-exception.filter';
import { AppError } from '../errors/app.error';
import { ErrorCode } from '../constants/error-codes';

describe('GlobalExceptionFilter', () => {
  let filter: GlobalExceptionFilter;
  let mockResponse: any;
  let mockArgumentsHost: ArgumentsHost;

  beforeEach(() => {
    filter = new GlobalExceptionFilter();
    mockResponse = {
      locals: {},
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    mockArgumentsHost = {
      switchToHttp: jest.fn().mockReturnValue({
        getResponse: () => mockResponse,
        getRequest: () => ({ method: 'GET', url: '/api/v1/test' }),
      }),
    } as unknown as ArgumentsHost;
  });

  it('should format AppError correctly', () => {
    const error = new AppError(
      ErrorCode.USER_NOT_FOUND,
      'User not found',
      HttpStatus.NOT_FOUND,
    );

    filter.catch(error, mockArgumentsHost);

    expect(mockResponse.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: ErrorCode.USER_NOT_FOUND,
        message: 'User not found',
        details: null,
      },
    });
  });

  it('answers 413 for a body over the limit, not 500', () => {
    const error = Object.assign(new Error('request entity too large'), {
      status: 413,
      type: 'entity.too.large',
    });

    filter.catch(error, mockArgumentsHost);

    expect(mockResponse.status).toHaveBeenCalledWith(413);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: ErrorCode.PAYLOAD_TOO_LARGE,
        message: 'Dữ liệu gửi lên quá lớn',
        details: null,
      },
    });
  });

  it('keeps masking other errors that carry a status', () => {
    filter.catch(
      Object.assign(new Error('Secret upstream'), { status: 404 }),
      mockArgumentsHost,
    );
    expect(mockResponse.status).toHaveBeenCalledWith(500);
  });

  it('should mask internal server errors with safe message', () => {
    const error = new Error('Secret DB connection failed');

    filter.catch(error, mockArgumentsHost);

    expect(mockResponse.status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: ErrorCode.INTERNAL_SERVER_ERROR,
        message: 'Đã xảy ra lỗi máy chủ',
        details: null,
      },
    });
  });
});
