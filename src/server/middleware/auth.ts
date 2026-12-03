import type {NextFunction, Request, Response} from 'express';
import jwt from 'jsonwebtoken';
import {serverConfig} from '../config.ts';
import type {UserRole} from '../db/database.ts';

export interface AuthTokenPayload {
  userId: number;
  username: string;
  email: string;
  role: UserRole;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthTokenPayload;
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, serverConfig.jwtSecret, {
    expiresIn: '12h',
    issuer: 'netvault-noc',
  });
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  return jwt.verify(token, serverConfig.jwtSecret, {
    issuer: 'netvault-noc',
  }) as AuthTokenPayload;
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({error: 'Authentication required'});
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  try {
    req.user = verifyAuthToken(token);
    next();
  } catch {
    res.status(401).json({error: 'Invalid or expired session token'});
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    res.status(401).json({error: 'Authentication required'});
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(401).json({error: 'Admin privileges required for this operation'});
    return;
  }
  next();
}
