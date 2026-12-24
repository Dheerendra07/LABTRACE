import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { AppError } from "./http";

/** Accepts one file, in the “file” field, held in memory. */
export function receiveFile(maxMb: number, tooLargeCode: string, what: string) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 5, fieldSize: 2_000 } }).single("file");
  return (req: Request, res: Response, next: NextFunction): void => {
    upload(req, res, (error: unknown) => {
      if (!error) return next();
      const tooLarge = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      next(tooLarge ? new AppError(413, tooLargeCode, `${what} can be up to ${maxMb} MB.`) : new AppError(400, "INVALID_UPLOAD", "Upload one file in the “file” field."));
    });
  };
}
