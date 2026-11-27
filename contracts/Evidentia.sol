// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// ERC-1056(did:ethr) 레지스트리에서 쓰는 조회 함수만
interface IDIDRegistry {
    function identityOwner(address identity) external view returns (address);
    function validDelegate(address identity, bytes32 delegateType, address delegate) external view returns (bool);
}

// 이벤트 CredentialRevoked와 에러 이름이 겹치지 않도록 에러는 라이브러리에 둔다.
library EvidentiaErrors {
    // 운영자, 발급 기관
    error NotOperator();
    error InvalidIdentity();
    error InvalidRoleMask();
    error IssuerAlreadyRegistered();
    error NotRegisteredIssuer();
    error NotIssuerController();

    // 자격
    error InvalidCredentialSignature();
    error RoleNotPermittedForIssuer();
    error CredentialNotYetValid();
    error CredentialExpired();
    error CredentialRevoked();
    error NotCredentialHolder();
    error WrongCase();
    error WrongRole();
    error AlreadyRevoked();
    error CredentialBeforeReinstatement();

    // 증거 등록
    error InvalidFileHash();
    error AcquiredInFuture();
    error AlreadyRegistered();
    error InvalidWitnessSignature();
    error WitnessIsCollector();

    // 인계, 보고서
    error EvidenceNotFound();
    error NotCustodian();
    error TransferPending();
    error NoPendingTransfer();
    error InvalidRecipient();
    error InvalidCommitment();
    error NotRecipient();
    error PossessionProofMismatch();
    error InvalidReportHash();
}

/// @title Evidentia: did:ethr 신원과 기관 발급 자격으로 디지털 증거의 등록과 인계 이력을 남긴다.
/// @notice 신원은 did:ethr 식별자(주소)이고, 그 신원을 움직이는 키는 DID 레지스트리가 정한다.
///   보관자와 이벤트의 당사자는 신원으로 기록하고, 실제로 트랜잭션을 보낸 키(actor)를 함께 남긴다.
contract Evidentia is EIP712 {
    // ---------- 역할 ----------
    uint8 public constant ROLE_HANDLER = 1; // 취급자: 등록, 인계, 수신, 보고서 연결
    uint8 public constant ROLE_WITNESS = 2; // 참관인: 등록 때 함께 서명
    uint8 public constant ROLE_VIEWER = 3; // 조회자: 체인에 쓰지 않는다. 게이트웨이의 조회 권한에 쓴다
    uint8 internal constant ALL_ROLES_MASK = (1 << 1) | (1 << 2) | (1 << 3);

    // ERC-1056 위임 종류. 트랜잭션은 sigAuth, 오프체인 서명(자격, 참관)은 veriKey
    bytes32 public constant DELEGATE_SIG_AUTH = "sigAuth";
    bytes32 public constant DELEGATE_VERI_KEY = "veriKey";

    // 신고 수집 일시가 블록 시각보다 이만큼까지 앞서는 것은 시계 차이로 허용한다
    uint64 public constant CLOCK_SKEW = 5 minutes;

    enum CredentialStatus {
        Valid,
        IssuerNotActive,
        BadSignature,
        RoleNotPermitted,
        NotYetValid,
        Expired,
        Revoked,
        BeforeReinstatement // 재등록한 기관의 자격인데 효력 시작이 재등록 시각보다 앞선다 (해제 전 자격)
    }

    struct Credential {
        bytes32 id; // 자격 고유 번호. 같은 내용을 다시 발급해도 다른 자격이 된다
        address issuer; // 발급 기관의 신원
        address subject; // 자격을 받은 사람의 신원
        uint8 role;
        bytes32 caseId; // keccak256(사건 이름)
        uint64 validFrom;
        uint64 validUntil;
    }

    // 참관 서명. signature가 비어 있으면 참관 없음
    struct Witness {
        address witness; // 참관인의 신원
        bytes signature; // Acquisition에 대한 서명
        Credential cred;
        bytes credSignature;
    }

    struct Evidence {
        bytes32 fileHash;
        bytes32 caseId;
        address custodian; // 보관자의 신원
        address pendingTo; // 인계 받을 신원 (없으면 0)
        bytes32 nonce;
        bytes32 commitment;
        uint64 requestedAt;
        uint64 seq;
    }

    struct Issuer {
        string name;
        uint8 roleMask; // 이 기관이 발급할 수 있는 역할 (비트 1<<role)
        uint64 registeredAt;
        uint64 removedAt;
    }

    bytes32 public constant CREDENTIAL_TYPEHASH = keccak256(
        "Credential(bytes32 id,address issuer,address subject,uint8 role,bytes32 caseId,uint64 validFrom,uint64 validUntil)"
    );
    bytes32 public constant ACQUISITION_TYPEHASH =
        keccak256("Acquisition(bytes32 fileHash,bytes32 caseId,address collector,uint64 acquiredAt)");

    IDIDRegistry public immutable didRegistry;
    address public operator; // 운영자의 신원

    mapping(address => Issuer) private _issuers;
    mapping(bytes32 => uint64) private _revokedAt; // 자격 다이제스트 => 폐기 시각
    mapping(address => uint64) private _reinstatedAt; // 발급 기관 => 마지막 재등록 시각 (재등록한 적 없으면 0)
    mapping(bytes32 => Evidence) public evidences;

    event OperatorChanged(address indexed previousOperator, address indexed newOperator, address actor);
    event IssuerRegistered(address indexed issuer, string name, uint8 roleMask, uint64 registeredAt);
    event IssuerRolesChanged(address indexed issuer, uint8 roleMask);
    event IssuerRemoved(address indexed issuer, uint64 removedAt);
    /// revokedBy가 issuer이면 발급 기관의 폐기, 자격 소유자이면 본인 폐기
    event CredentialRevoked(
        bytes32 indexed credDigest,
        address indexed issuer,
        address indexed revokedBy,
        address actor,
        uint64 revokedAt
    );
    event EvidenceRegistered(
        bytes32 indexed id,
        bytes32 indexed caseId,
        address indexed custodian,
        address actor,
        bytes32 fileHash,
        uint64 acquiredAt,
        string tool,
        string target,
        bytes32 credDigest,
        address issuer,
        address witness,
        bytes32 witnessCredDigest,
        address witnessIssuer
    );
    event TransferRequested(
        bytes32 indexed id,
        address indexed from,
        address indexed to,
        address actor,
        bytes32 nonce,
        bytes32 commitment,
        uint64 seq,
        bytes32 credDigest,
        address issuer
    );
    event TransferCancelled(bytes32 indexed id, address indexed from, address indexed to, address actor, uint64 seq);
    event TransferCompleted(
        bytes32 indexed id,
        address indexed from,
        address indexed to,
        address actor,
        uint64 seq,
        bytes32 credDigest,
        address issuer
    );
    event ReportAttached(
        bytes32 indexed id,
        bytes32 indexed reportHash,
        address indexed custodian,
        address actor,
        bytes32 credDigest,
        address issuer
    );

    modifier onlyOperator() {
        if (!isController(operator, msg.sender)) revert EvidentiaErrors.NotOperator();
        _;
    }

    constructor(IDIDRegistry registry, address operatorIdentity) EIP712("Evidentia", "1") {
        if (address(registry) == address(0) || operatorIdentity == address(0)) revert EvidentiaErrors.InvalidIdentity();
        didRegistry = registry;
        operator = operatorIdentity;
        emit OperatorChanged(address(0), operatorIdentity, msg.sender);
    }

    // ---------- 신원 ----------

    /// identity를 대신해 트랜잭션을 보낼 수 있는 키인가 (소유 키 또는 유효한 sigAuth 위임)
    function isController(address identity, address actor) public view returns (bool) {
        if (identity == address(0) || actor == address(0)) return false;
        return didRegistry.identityOwner(identity) == actor || didRegistry.validDelegate(identity, DELEGATE_SIG_AUTH, actor);
    }

    /// identity의 이름으로 오프체인 서명을 할 수 있는 키인가 (소유 키 또는 유효한 veriKey 위임)
    function isSigner(address identity, address signer) public view returns (bool) {
        if (identity == address(0) || signer == address(0)) return false;
        return didRegistry.identityOwner(identity) == signer || didRegistry.validDelegate(identity, DELEGATE_VERI_KEY, signer);
    }

    // ---------- 운영자, 발급 기관 ----------

    function setOperator(address newOperator) external onlyOperator {
        if (newOperator == address(0)) revert EvidentiaErrors.InvalidIdentity();
        emit OperatorChanged(operator, newOperator, msg.sender);
        operator = newOperator;
    }

    /// 처음 등록하거나, 해제된 기관을 다시 등록한다. 재등록이면 그 시각 이전에 효력이 시작되는 자격은 무효가 된다.
    function registerIssuer(address issuer, string calldata name, uint8 roleMask) external onlyOperator {
        if (issuer == address(0)) revert EvidentiaErrors.InvalidIdentity();
        _checkRoleMask(roleMask);
        if (isActiveIssuer(issuer)) revert EvidentiaErrors.IssuerAlreadyRegistered();
        uint64 nowTs = uint64(block.timestamp);
        if (_issuers[issuer].registeredAt != 0) _reinstatedAt[issuer] = nowTs;
        _issuers[issuer] = Issuer(name, roleMask, nowTs, 0);
        emit IssuerRegistered(issuer, name, roleMask, nowTs);
    }

    function reinstatedAt(address issuer) external view returns (uint64) {
        return _reinstatedAt[issuer];
    }

    function setIssuerRoles(address issuer, uint8 roleMask) external onlyOperator {
        if (!isActiveIssuer(issuer)) revert EvidentiaErrors.NotRegisteredIssuer();
        _checkRoleMask(roleMask);
        _issuers[issuer].roleMask = roleMask;
        emit IssuerRolesChanged(issuer, roleMask);
    }

    function removeIssuer(address issuer) external onlyOperator {
        if (!isActiveIssuer(issuer)) revert EvidentiaErrors.NotRegisteredIssuer();
        uint64 nowTs = uint64(block.timestamp);
        _issuers[issuer].removedAt = nowTs;
        emit IssuerRemoved(issuer, nowTs);
    }

    function getIssuer(address issuer)
        external
        view
        returns (string memory name, uint8 roleMask, uint64 registeredAt, uint64 removedAt)
    {
        Issuer storage i = _issuers[issuer];
        return (i.name, i.roleMask, i.registeredAt, i.removedAt);
    }

    function isActiveIssuer(address issuer) public view returns (bool) {
        Issuer storage i = _issuers[issuer];
        return i.registeredAt != 0 && i.removedAt == 0;
    }

    // ---------- 자격 ----------

    function credentialDigest(Credential calldata c) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(CREDENTIAL_TYPEHASH, c.id, c.issuer, c.subject, c.role, c.caseId, c.validFrom, c.validUntil)
            )
        );
    }

    /// 자격 자체의 상태 (누가 쓰는지, 어느 사건·역할에 쓰는지는 보지 않는다). 화면과 게이트웨이가 쓴다.
    function checkCredential(Credential calldata c, bytes calldata sig)
        public
        view
        returns (CredentialStatus status, bytes32 digest, address signer)
    {
        digest = credentialDigest(c);
        if (!isActiveIssuer(c.issuer)) return (CredentialStatus.IssuerNotActive, digest, address(0));
        ECDSA.RecoverError err;
        (signer, err,) = ECDSA.tryRecover(digest, sig);
        if (err != ECDSA.RecoverError.NoError || !isSigner(c.issuer, signer)) {
            return (CredentialStatus.BadSignature, digest, signer);
        }
        if (c.role > 7 || (_issuers[c.issuer].roleMask & (uint8(1) << c.role)) == 0) {
            return (CredentialStatus.RoleNotPermitted, digest, signer);
        }
        if (c.validFrom < _reinstatedAt[c.issuer]) return (CredentialStatus.BeforeReinstatement, digest, signer);
        if (block.timestamp < c.validFrom) return (CredentialStatus.NotYetValid, digest, signer);
        if (block.timestamp > c.validUntil) return (CredentialStatus.Expired, digest, signer);
        if (_revokedAt[digest] != 0) return (CredentialStatus.Revoked, digest, signer);
        return (CredentialStatus.Valid, digest, signer);
    }

    function revokedAt(bytes32 digest) external view returns (uint64) {
        return _revokedAt[digest];
    }

    /// 발급 기관의 폐기. 그 기관 신원의 키로만 할 수 있다 (해제된 기관도 자기 자격은 폐기할 수 있다).
    function revokeCredential(Credential calldata c) external {
        if (_issuers[c.issuer].registeredAt == 0) revert EvidentiaErrors.NotRegisteredIssuer();
        if (!isController(c.issuer, msg.sender)) revert EvidentiaErrors.NotIssuerController();
        _revoke(c, c.issuer);
    }

    /// 자격 소유자의 본인 폐기 (키 분실 의심, 퇴사 등)
    function revokeOwnCredential(Credential calldata c) external {
        if (!isController(c.subject, msg.sender)) revert EvidentiaErrors.NotCredentialHolder();
        _revoke(c, c.subject);
    }

    // ---------- 증거 등록 ----------

    function evidenceId(bytes32 fileHash, bytes32 caseId) public pure returns (bytes32) {
        return keccak256(abi.encode(fileHash, caseId));
    }

    function registerEvidence(
        bytes32 fileHash,
        uint64 acquiredAt,
        string calldata tool,
        string calldata target,
        Credential calldata cred,
        bytes calldata sig,
        Witness calldata witness
    ) external returns (bytes32 id) {
        if (!isController(cred.subject, msg.sender)) revert EvidentiaErrors.NotCredentialHolder();
        bytes32 credDigest = _requireCredential(cred, sig, cred.caseId, cred.subject, ROLE_HANDLER);
        if (fileHash == bytes32(0)) revert EvidentiaErrors.InvalidFileHash();
        if (acquiredAt > block.timestamp + CLOCK_SKEW) revert EvidentiaErrors.AcquiredInFuture();

        id = evidenceId(fileHash, cred.caseId);
        if (evidences[id].custodian != address(0)) revert EvidentiaErrors.AlreadyRegistered();

        (bytes32 witnessDigest, address witnessIssuer) = _verifyWitness(witness, fileHash, cred.caseId, cred.subject, acquiredAt);

        Evidence storage e = evidences[id];
        e.fileHash = fileHash;
        e.caseId = cred.caseId;
        e.custodian = cred.subject;

        emit EvidenceRegistered(
            id,
            cred.caseId,
            cred.subject,
            msg.sender,
            fileHash,
            acquiredAt,
            tool,
            target,
            credDigest,
            cred.issuer,
            witness.signature.length == 0 ? address(0) : witness.witness,
            witnessDigest,
            witnessIssuer
        );
    }

    // ---------- 인계 ----------

    function offerTransfer(
        bytes32 id,
        address to,
        bytes32 nonce,
        bytes32 commitment,
        Credential calldata cred,
        bytes calldata sig
    ) external {
        Evidence storage e = _evidence(id);
        if (!isController(e.custodian, msg.sender)) revert EvidentiaErrors.NotCustodian();
        if (e.pendingTo != address(0)) revert EvidentiaErrors.TransferPending();
        if (to == address(0) || to == e.custodian) revert EvidentiaErrors.InvalidRecipient();
        if (commitment == bytes32(0) || nonce == bytes32(0)) revert EvidentiaErrors.InvalidCommitment();
        bytes32 credDigest = _requireCredential(cred, sig, e.caseId, e.custodian, ROLE_HANDLER);

        e.pendingTo = to;
        e.nonce = nonce;
        e.commitment = commitment;
        e.requestedAt = uint64(block.timestamp);

        emit TransferRequested(id, e.custodian, to, msg.sender, nonce, commitment, e.seq, credDigest, cred.issuer);
    }

    /// 요청 취소에는 자격을 요구하지 않는다 (자격이 폐기된 보관자도 걸린 요청을 거둘 수 있어야 한다).
    function cancelTransfer(bytes32 id) external {
        Evidence storage e = _evidence(id);
        if (!isController(e.custodian, msg.sender)) revert EvidentiaErrors.NotCustodian();
        if (e.pendingTo == address(0)) revert EvidentiaErrors.NoPendingTransfer();
        address to = e.pendingTo;
        _clearPending(e);
        emit TransferCancelled(id, e.custodian, to, msg.sender, e.seq);
    }

    function acceptTransfer(bytes32 id, bytes32 proof, Credential calldata cred, bytes calldata sig) external {
        Evidence storage e = _evidence(id);
        if (e.pendingTo == address(0) || !isController(e.pendingTo, msg.sender)) revert EvidentiaErrors.NotRecipient();
        bytes32 credDigest = _requireCredential(cred, sig, e.caseId, e.pendingTo, ROLE_HANDLER);
        if (keccak256(abi.encodePacked(proof)) != e.commitment) revert EvidentiaErrors.PossessionProofMismatch();

        address from = e.custodian;
        address to = e.pendingTo;
        e.custodian = to;
        _clearPending(e);
        e.seq += 1;

        emit TransferCompleted(id, from, to, msg.sender, e.seq, credDigest, cred.issuer);
    }

    // ---------- 보고서 ----------

    function attachReport(bytes32 id, bytes32 reportHash, Credential calldata cred, bytes calldata sig) external {
        Evidence storage e = _evidence(id);
        if (!isController(e.custodian, msg.sender)) revert EvidentiaErrors.NotCustodian();
        if (reportHash == bytes32(0)) revert EvidentiaErrors.InvalidReportHash();
        bytes32 credDigest = _requireCredential(cred, sig, e.caseId, e.custodian, ROLE_HANDLER);
        emit ReportAttached(id, reportHash, e.custodian, msg.sender, credDigest, cred.issuer);
    }

    // ---------- 내부 ----------

    function _checkRoleMask(uint8 roleMask) private pure {
        if (roleMask == 0 || (roleMask & ~ALL_ROLES_MASK) != 0) revert EvidentiaErrors.InvalidRoleMask();
    }

    function _evidence(bytes32 id) private view returns (Evidence storage e) {
        e = evidences[id];
        if (e.custodian == address(0)) revert EvidentiaErrors.EvidenceNotFound();
    }

    function _revoke(Credential calldata c, address revokedBy) private {
        bytes32 digest = credentialDigest(c);
        if (_revokedAt[digest] != 0) revert EvidentiaErrors.AlreadyRevoked();
        uint64 nowTs = uint64(block.timestamp);
        _revokedAt[digest] = nowTs;
        emit CredentialRevoked(digest, c.issuer, revokedBy, msg.sender, nowTs);
    }

    /// 자격 상태와 쓰임(사건, 소유자, 역할)을 확인한다. 누가 트랜잭션을 보냈는지는 호출하는 쪽이 따로 확인한다.
    function _requireCredential(
        Credential calldata c,
        bytes calldata sig,
        bytes32 expectedCase,
        address expectedSubject,
        uint8 expectedRole
    ) private view returns (bytes32 digest) {
        CredentialStatus status;
        (status, digest,) = checkCredential(c, sig);
        if (status == CredentialStatus.IssuerNotActive) revert EvidentiaErrors.NotRegisteredIssuer();
        if (status == CredentialStatus.BadSignature) revert EvidentiaErrors.InvalidCredentialSignature();
        if (status == CredentialStatus.RoleNotPermitted) revert EvidentiaErrors.RoleNotPermittedForIssuer();
        if (status == CredentialStatus.NotYetValid) revert EvidentiaErrors.CredentialNotYetValid();
        if (status == CredentialStatus.Expired) revert EvidentiaErrors.CredentialExpired();
        if (status == CredentialStatus.Revoked) revert EvidentiaErrors.CredentialRevoked();
        if (status == CredentialStatus.BeforeReinstatement) revert EvidentiaErrors.CredentialBeforeReinstatement();
        if (c.subject != expectedSubject) revert EvidentiaErrors.NotCredentialHolder();
        if (c.caseId != expectedCase) revert EvidentiaErrors.WrongCase();
        if (c.role != expectedRole) revert EvidentiaErrors.WrongRole();
    }

    function _verifyWitness(
        Witness calldata w,
        bytes32 fileHash,
        bytes32 caseId,
        address collector,
        uint64 acquiredAt
    ) private view returns (bytes32 witnessDigest, address witnessIssuer) {
        if (w.signature.length == 0) return (bytes32(0), address(0));

        bytes32 acqDigest =
            _hashTypedDataV4(keccak256(abi.encode(ACQUISITION_TYPEHASH, fileHash, caseId, collector, acquiredAt)));
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(acqDigest, w.signature);
        if (err != ECDSA.RecoverError.NoError || !isSigner(w.witness, signer)) {
            revert EvidentiaErrors.InvalidWitnessSignature();
        }
        // 같은 신원이거나, 등록자 신원의 키로 서명했으면 서로 다른 두 주체의 서명이 아니다
        if (w.witness == collector || isSigner(collector, signer)) revert EvidentiaErrors.WitnessIsCollector();

        witnessDigest = _requireCredential(w.cred, w.credSignature, caseId, w.witness, ROLE_WITNESS);
        witnessIssuer = w.cred.issuer;
    }

    function _clearPending(Evidence storage e) private {
        e.pendingTo = address(0);
        e.nonce = bytes32(0);
        e.commitment = bytes32(0);
        e.requestedAt = 0;
    }
}
