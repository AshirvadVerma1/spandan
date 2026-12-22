import crypto from 'crypto'
import PasswordResetToken from '../models/PasswordResetToken.js'

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex')
const TOKEN_EXPIRY_MS = 3600000 // 1 hour

export const generateResetToken = async (email) => {
  const token = crypto.randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + TOKEN_EXPIRY_MS)
  
  await PasswordResetToken.findOneAndDelete({ email: email.toLowerCase() })
  
  const resetToken = new PasswordResetToken({
    email: email.toLowerCase(),
    token: sha256(token), // only the hash is stored (#27)
    expires
  })
  
  await resetToken.save()
  
  // Clean up all expired tokens
  await PasswordResetToken.deleteMany({ expires: { $lt: new Date() } })
  
  return token
}

export const verifyResetToken = async (token) => {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) return { valid: false, message: 'Invalid or expired token' } // #1: reject objects/operators
  const resetToken = await PasswordResetToken.findOne({ token: sha256(token) })
  
  if (!resetToken) {
    return { valid: false, message: 'Invalid or expired token' }
  }
  
  if (resetToken.expires < new Date()) {
    await PasswordResetToken.findByIdAndDelete(resetToken._id)
    return { valid: false, message: 'Token has expired' }
  }
  
  if (resetToken.used) {
    return { valid: false, message: 'Token has already been used' }
  }
  
  return { valid: true, email: resetToken.email }
}

export const resetPassword = async (token, newPassword) => {
  const { valid, email, message } = await verifyResetToken(token)
  
  if (!valid) {
    throw new Error(message)
  }
  
  const User = (await import('../models/User.js')).default
  
  // Atomically consume the token (single use, race-free) before touching the password
  const consumed = await PasswordResetToken.findOneAndUpdate({ token: sha256(token), used: false }, { used: true })
  if (!consumed) throw new Error('Invalid or expired token')
  const user = await User.findOne({ email: String(email) })
  
  if (!user) {
    throw new Error('User not found')
  }
  
  user.password = newPassword
  await user.save()
  
  
  return true
}

// Periodic cleanup for expired tokens (call this periodically)
export const cleanupExpiredTokens = async () => {
  const result = await PasswordResetToken.deleteMany({ expires: { $lt: new Date() } })
  return result.deletedCount
}