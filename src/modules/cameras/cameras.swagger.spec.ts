import {
  cameraDataSchema,
  createCameraBodySchema,
  updateCameraBodySchema,
} from './cameras.swagger';

describe('Camera Swagger contracts', () => {
  it('documents connection configuration as write-only', () => {
    expect(createCameraBodySchema.properties).toHaveProperty('connectionUrl');
    expect(updateCameraBodySchema.properties).toHaveProperty('connectionUrl');
    expect(cameraDataSchema.properties).not.toHaveProperty('connectionUrl');
    expect(cameraDataSchema.properties).not.toHaveProperty('streamUrl');
  });

  it('exposes truthful safe metadata and no credentials or stream secrets', () => {
    expect(cameraDataSchema.properties.connectivityStatus.enum).toEqual([
      'unknown',
      'pending',
      'pairing_expired',
      'online',
      'offline',
    ]);
    for (const field of [
      'password',
      'token',
      'credentials',
      'serialNumber',
      'registerDeviceId',
      'aiResult',
    ]) {
      expect(cameraDataSchema.properties).not.toHaveProperty(field);
    }
  });

  it('never lets an update change the vendor', () => {
    expect(createCameraBodySchema.properties).toHaveProperty('vendor');
    expect(updateCameraBodySchema.properties).not.toHaveProperty('vendor');
  });
});
