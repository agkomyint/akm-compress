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
export declare const OUTPUT_MIME_TYPE = "image/webp";
export declare const OUTPUT_EXTENSION = "webp";
export declare function formatFileSize(bytes: number): string;
export declare function createPreviewAsset(file: File): Promise<{
    previewUrl: string;
    info: PreviewInfo;
}>;
export declare function compressImage(file: File, options?: CompressionOptions): Promise<CompressionResult>;
export declare const runCompressionPipeline: typeof compressImage;
