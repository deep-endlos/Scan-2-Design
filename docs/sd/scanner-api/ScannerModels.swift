// Request and response bodies of the NestLIKE scanner API. See README.md.
// Optional properties may be absent. Timestamps stay as String: they carry
// fractions of a second, which JSONDecoder's .iso8601 strategy rejects.
import Foundation

// MARK: - Sign in

struct Login: Encodable {
    let email: String
    let password: String
    var client = "scanner"
}

struct Refresh: Encodable {
    var client = "scanner"
    let refreshToken: String
}

struct Tokens: Codable {
    let accessToken: String
    let refreshToken: String
}

struct User: Decodable {
    let _id: String
    let name: String?
    let email: String?
    let phone: String?
    let imageURL: String?
    let status: String
    let isEmailVerified: Bool
    let isPhoneVerified: Bool
    let isPasswordSet: Bool?
    let s2dVerified: Bool
}

struct Session: Decodable {
    let user: User
    let accessToken: String
    let refreshToken: String
}

struct Me: Decodable {
    struct Challenge: Decodable {
        let pending: Bool
        let expiresAt: String?
    }
    let user: User
    let s2dChallenge: Challenge
}

struct Done: Decodable {
    let success: Bool
}

// MARK: - QR sign-in

struct Redeem: Encodable {
    let code: String
}

/// The session fields are present only when the request carried no token.
struct Paired: Decodable {
    let projectId: String
    let user: User?
    let accessToken: String?
    let refreshToken: String?
}

// MARK: - Projects

struct Project: Decodable, Identifiable {
    let id: String
    let name: String
    let propertyType: String   // apartment, villa, bungalow, office
    let source: String
    let status: String
    let createdAt: String
    let updatedAt: String
}

struct ProjectList: Decodable {
    let items: [Project]
    let page: Int
    let pageSize: Int
    let total: Int
}

struct ScanReadiness: Decodable {
    let expectedRevision: String
    let replacementRequired: Bool
    let existingArchitecture: Bool
    let existingDesign: Bool
    let activeProcessing: Bool
}

// MARK: - Scan and upload

struct Intent: Encodable {
    let expectedRevision: String
    var confirmReplacement = false   // the app never replaces a layout
}

struct AssetRequest: Encodable {
    var kind = "captured_structure_json"
    var mediaType = "application/json"
    let byteLength: Int
    let sha256: String               // 64 lowercase hex characters
}

struct Upload: Decodable {
    let assetId: String
    let uploadUrl: URL
    let headers: [String: String]
    let expiresAt: String
}

struct Verified: Decodable {
    let assetId: String
    let status: String
}

struct Ingest: Encodable {
    let assetId: String
    var autoPublish = true
}

struct Accepted: Decodable {
    let projectId: String
    let scanId: String
    let sourceId: String
    let jobId: String
}

struct ScanStatus: Decodable {
    struct Failure: Decodable {
        let code: String
        let message: String
    }
    let projectId: String
    let scanId: String
    let expectedRevision: String
    let status: String
    let expiresAt: String
    let sourceId: String?
    let jobId: String?
    let progress: Int?
    let error: Failure?
    let retryable: Bool?
}
