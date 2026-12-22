import type { NativeKtx2Format } from './raster-ktx.js';
import {
  KHR_DF_CHANNEL_RGBSDA_ALPHA,
  KHR_DF_CHANNEL_RGBSDA_BLUE,
  KHR_DF_CHANNEL_RGBSDA_GREEN,
  KHR_DF_CHANNEL_RGBSDA_RED,
  VK_FORMAT_R8G8B8A8_UNORM,
} from './ktx2-constants.js';
import { MSDF_COMPRESSED_CONTAINER, MSDF_COMPRESSED_FORMAT_VERSION, MSDF_FORMAT_VERSION } from './msdf-contract.js';

export const MSDF_RGBA8: NativeKtx2Format = {
  vkFormat: VK_FORMAT_R8G8B8A8_UNORM,
  blockWidth: 1,
  blockHeight: 1,
  bytesPerBlock: 4,
  uncompressedChannelTypes: [
    KHR_DF_CHANNEL_RGBSDA_RED,
    KHR_DF_CHANNEL_RGBSDA_GREEN,
    KHR_DF_CHANNEL_RGBSDA_BLUE,
    KHR_DF_CHANNEL_RGBSDA_ALPHA,
  ],
};

export type MsdfPageContainer = 'ktx2' | typeof MSDF_COMPRESSED_CONTAINER;

/** The one page container each readable MSDF raster version stores; `undefined` for a version nothing reads. */
export function msdfPageContainer(version: unknown): MsdfPageContainer | undefined {
  if (version === MSDF_FORMAT_VERSION) return 'ktx2';
  return version === MSDF_COMPRESSED_FORMAT_VERSION ? MSDF_COMPRESSED_CONTAINER : undefined;
}
