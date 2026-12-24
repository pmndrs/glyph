import type { NativeKtx2Format } from './raster-ktx.js';
import {
  KHR_DF_CHANNEL_RGBSDA_ALPHA,
  KHR_DF_CHANNEL_RGBSDA_BLUE,
  KHR_DF_CHANNEL_RGBSDA_GREEN,
  KHR_DF_CHANNEL_RGBSDA_RED,
  VK_FORMAT_R8G8B8A8_UNORM,
} from './ktx2-constants.js';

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
