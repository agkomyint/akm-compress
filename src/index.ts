export type PreviewInfo = {
  name: string;
  type: string;
  size: number;
  width: number;
  height: number;
};

export type CompressionResult = {
  file: File;
  previewUrl: string;
  info: PreviewInfo;
  savedBytes: number;
};

export type CompressionOptions = {
  maxOutputBytes?: number;
  maxDimension?: number;
  preserveDimensions?: boolean;
  minQuality?: number;
  maxQuality?: number;
};

type CompressionStage = {
  blur: number;
  colorLevels: number | null;
  alphaLevels: number | null;
};

type Dimensions = {
  width: number;
  height: number;
};

const DEFAULT_MAX_DIMENSION = 1600;
const DEFAULT_MIN_QUALITY = 0.38;
const DEFAULT_MAX_QUALITY = 0.86;
const DEFAULT_MIN_TARGET_BYTES = 12_000;
const DEFAULT_MAX_TARGET_BYTES = 350_000;
const QUALITY_SEARCH_PRECISION = 0.015;

const COMPRESSION_STAGES: CompressionStage[] = [
  { blur: 0, colorLevels: null, alphaLevels: null },
  { blur: 0.15, colorLevels: 96, alphaLevels: 96 },
  { blur: 0.3, colorLevels: 64, alphaLevels: 64 },
  { blur: 0.45, colorLevels: 48, alphaLevels: 48 },
  { blur: 0.75, colorLevels: 32, alphaLevels: 32 },
  { blur: 1.1, colorLevels: 24, alphaLevels: 24 },
];

export const OUTPUT_MIME_TYPE = "image/webp";
export const OUTPUT_EXTENSION = "webp";

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function buildOutputFileName(fileName: string) {
  const baseName = fileName.replace(/\.[^.]+$/, "") || "compressed-image";
  return `${baseName}.${OUTPUT_EXTENSION}`;
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Compression failed."));
          return;
        }

        resolve(blob);
      },
      OUTPUT_MIME_TYPE,
      quality,
    );
  });
}

function loadImageElement(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new window.Image();

    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(image);
    };

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("The selected file could not be read as an image."));
    };

    image.src = objectUrl;
  });
}

function quantizeChannel(value: number, levels: number | null) {
  if (!levels) {
    return value;
  }

  if (levels <= 1) {
    return value < 128 ? 0 : 255;
  }

  const step = 255 / (levels - 1);
  return Math.max(0, Math.min(255, Math.round(value / step) * step));
}

function simplifyPixels(imageData: ImageData, stage: CompressionStage) {
  if (!stage.colorLevels && !stage.alphaLevels) {
    return imageData;
  }

  const { data } = imageData;

  for (let index = 0; index < data.length; index += 4) {
    data[index] = quantizeChannel(data[index], stage.colorLevels);
    data[index + 1] = quantizeChannel(data[index + 1], stage.colorLevels);
    data[index + 2] = quantizeChannel(data[index + 2], stage.colorLevels);
    data[index + 3] = quantizeChannel(data[index + 3], stage.alphaLevels);
  }

  return imageData;
}

function getOutputDimensions(
  sourceWidth: number,
  sourceHeight: number,
  options: CompressionOptions,
): Dimensions {
  if (options.preserveDimensions) {
    return { width: sourceWidth, height: sourceHeight };
  }

  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const longestSide = Math.max(sourceWidth, sourceHeight);

  if (longestSide <= maxDimension) {
    return { width: sourceWidth, height: sourceHeight };
  }

  const scale = maxDimension / longestSide;

  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  };
}

function getTargetBytes(
  inputSize: number,
  outputDimensions: Dimensions,
  options: CompressionOptions,
) {
  if (options.maxOutputBytes) {
    return options.maxOutputBytes;
  }

  const pixelBudget = Math.round(
    outputDimensions.width * outputDimensions.height * 0.06,
  );
  const sourceBudget = Math.round(inputSize * 0.45);
  const computedBudget = Math.min(pixelBudget, sourceBudget);
  const boundedBudget = clamp(
    computedBudget,
    DEFAULT_MIN_TARGET_BYTES,
    DEFAULT_MAX_TARGET_BYTES,
  );

  return Math.min(Math.max(4_000, inputSize - 1_024), boundedBudget);
}

function renderStage(
  image: HTMLImageElement,
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  stage: CompressionStage,
  dimensions: Dimensions,
) {
  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.filter = stage.blur > 0 ? `blur(${stage.blur}px)` : "none";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  context.filter = "none";

  const simplified = simplifyPixels(
    context.getImageData(0, 0, canvas.width, canvas.height),
    stage,
  );

  context.putImageData(simplified, 0, 0);
}

async function findBestBlobForStage(
  canvas: HTMLCanvasElement,
  minQuality: number,
  maxQuality: number,
  targetBytes: number,
) {
  const highestQualityBlob = await canvasToBlob(canvas, maxQuality);

  if (highestQualityBlob.size <= targetBytes) {
    return {
      bestUnderTarget: highestQualityBlob,
      smallestTried: highestQualityBlob,
    };
  }

  const lowestQualityBlob = await canvasToBlob(canvas, minQuality);

  if (lowestQualityBlob.size > targetBytes) {
    return {
      bestUnderTarget: null,
      smallestTried: lowestQualityBlob,
    };
  }

  let low = minQuality;
  let high = maxQuality;
  let bestUnderTarget = lowestQualityBlob;
  let smallestTried = lowestQualityBlob;

  while (high - low > QUALITY_SEARCH_PRECISION) {
    const mid = (low + high) / 2;
    const blob = await canvasToBlob(canvas, mid);

    if (blob.size < smallestTried.size) {
      smallestTried = blob;
    }

    if (blob.size <= targetBytes) {
      bestUnderTarget = blob;
      low = mid;
    } else {
      high = mid;
    }
  }

  const finalBlob = await canvasToBlob(canvas, low);

  if (finalBlob.size < smallestTried.size) {
    smallestTried = finalBlob;
  }

  if (finalBlob.size <= targetBytes && finalBlob.size >= bestUnderTarget.size) {
    bestUnderTarget = finalBlob;
  }

  return {
    bestUnderTarget,
    smallestTried,
  };
}

export function createPreviewAsset(file: File) {
  return new Promise<{ previewUrl: string; info: PreviewInfo }>(
    (resolve, reject) => {
      const previewUrl = URL.createObjectURL(file);
      const image = new window.Image();

      image.onload = () => {
        resolve({
          previewUrl,
          info: {
            name: file.name,
            type: file.type,
            size: file.size,
            width: image.width,
            height: image.height,
          },
        });
      };

      image.onerror = () => {
        URL.revokeObjectURL(previewUrl);
        reject(new Error("The selected file could not be previewed."));
      };

      image.src = previewUrl;
    },
  );
}

async function compressWithCanvas(file: File, options: CompressionOptions) {
  const image = await loadImageElement(file);
  const outputDimensions = getOutputDimensions(image.width, image.height, options);
  const targetBytes = getTargetBytes(file.size, outputDimensions, options);
  const minQuality = clamp(
    options.minQuality ?? DEFAULT_MIN_QUALITY,
    0.01,
    1,
  );
  const maxQuality = clamp(
    options.maxQuality ?? DEFAULT_MAX_QUALITY,
    minQuality,
    1,
  );
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  let fallbackBlob: Blob | null = null;

  if (!context) {
    throw new Error("Canvas is not available in this browser.");
  }

  for (const stage of COMPRESSION_STAGES) {
    renderStage(image, canvas, context, stage, outputDimensions);

    const result = await findBestBlobForStage(
      canvas,
      minQuality,
      maxQuality,
      targetBytes,
    );

    if (!fallbackBlob || result.smallestTried.size < fallbackBlob.size) {
      fallbackBlob = result.smallestTried;
    }

    if (result.bestUnderTarget) {
      return new File([result.bestUnderTarget], buildOutputFileName(file.name), {
        type: OUTPUT_MIME_TYPE,
        lastModified: Date.now(),
      });
    }
  }

  if (!fallbackBlob) {
    throw new Error("Compression failed.");
  }

  return new File([fallbackBlob], buildOutputFileName(file.name), {
    type: OUTPUT_MIME_TYPE,
    lastModified: Date.now(),
  });
}

export async function compressImage(
  file: File,
  options: CompressionOptions = {},
): Promise<CompressionResult> {
  const compressedFile = await compressWithCanvas(file, options);
  const outputAsset = await createPreviewAsset(compressedFile);

  return {
    file: compressedFile,
    previewUrl: outputAsset.previewUrl,
    info: outputAsset.info,
    savedBytes: Math.max(0, file.size - compressedFile.size),
  };
}

export const runCompressionPipeline = compressImage;
