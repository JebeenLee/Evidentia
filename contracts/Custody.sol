// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

// 이벤트 CredentialRevoked와 에러 CredentialRevoked의 이름이 같아서, 에러는 라이브러리에 둔다.
library CustodyErrors {
    error NotRegisteredIssuer();
    error NotCredentialHolder();
    error WrongCase();
    error CredentialExpired();
    error CredentialRevoked();

    error IssuerAlreadyRegistered();
    error AlreadyRevoked();

    error AlreadyRegistered();
    error InvalidWitnessSignature();
    error WitnessIsCollector();

    error NotCustodian();
    error TransferPending();
    error NoPendingTransfer();
    error InvalidRecipient();
    error NotRecipient();
    error PossessionProofMismatch();
}

contract Custody is EIP712, Ownable {
    struct Credential {
        address holder;
        bytes32 caseId;
        uint8 role;
        uint64 validUntil;
    }

    struct Evidence {
        bytes32 fileHash;
        bytes32 caseId;
        address custodian;
        address pendingTo;
        bytes32 nonce;
        bytes32 commitment;
        uint64 requestedAt;
        uint64 seq;
    }

    // 참관 서명. signature가 비어 있으면 참관 없음.
    struct Witness {
        bytes signature;
        Credential cred;
        bytes credSignature;
    }

    struct Issuer {
        string name;
        uint64 registeredAt;
        uint64 removedAt;
    }

    bytes32 public constant CREDENTIAL_TYPEHASH =
        keccak256("Credential(address holder,bytes32 caseId,uint8 role,uint64 validUntil)");
    bytes32 public constant ACQUISITION_TYPEHASH =
        keccak256("Acquisition(bytes32 fileHash,bytes32 caseId,address collector,uint64 acquiredAt)");

    mapping(address => Issuer) private _issuers;
    // (발급자, 자격 다이제스트) => 발급자가 폐기한 시각
    mapping(address => mapping(bytes32 => uint64)) private _issuerRevokedAt;
    // 자격 다이제스트 => 소유자 본인이 폐기한 시각 (다이제스트에 holder가 포함되므로 본인만 설정 가능)
    mapping(bytes32 => uint64) private _holderRevokedAt;

    mapping(bytes32 => Evidence) public evidences;

    event IssuerRegistered(address indexed issuer, string name, uint64 registeredAt);
    event IssuerRemoved(address indexed issuer, uint64 removedAt);
    // 본인 폐기이면 issuer는 address(0)
    event CredentialRevoked(
        bytes32 indexed credDigest,
        address indexed issuer,
        address indexed revokedBy,
        uint64 revokedAt
    );
    event EvidenceRegistered(
        bytes32 indexed id,
        bytes32 indexed caseId,
        address indexed custodian,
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
        bytes32 nonce,
        bytes32 commitment,
        uint64 seq,
        bytes32 credDigest,
        address issuer
    );
    event TransferCancelled(bytes32 indexed id, address indexed from, address indexed to, uint64 seq);
    event TransferCompleted(
        bytes32 indexed id,
        address indexed from,
        address indexed to,
        uint64 seq,
        bytes32 credDigest,
        address issuer
    );
    event ReportAttached(
        bytes32 indexed id,
        bytes32 indexed reportHash,
        address indexed custodian,
        bytes32 credDigest,
        address issuer
    );

    constructor() EIP712("CustodyChain", "1") Ownable(msg.sender) {}

    // ---------- 발급자 관리 ----------

    function registerIssuer(address issuer, string calldata name) external onlyOwner {
        if (_issuers[issuer].registeredAt != 0) revert CustodyErrors.IssuerAlreadyRegistered();
        uint64 nowTs = uint64(block.timestamp);
        _issuers[issuer] = Issuer(name, nowTs, 0);
        emit IssuerRegistered(issuer, name, nowTs);
    }

    function removeIssuer(address issuer) external onlyOwner {
        if (!_isActiveIssuer(issuer)) revert CustodyErrors.NotRegisteredIssuer();
        uint64 nowTs = uint64(block.timestamp);
        _issuers[issuer].removedAt = nowTs;
        emit IssuerRemoved(issuer, nowTs);
    }

    function getIssuer(address issuer)
        external
        view
        returns (string memory name, uint64 registeredAt, uint64 removedAt)
    {
        Issuer storage i = _issuers[issuer];
        return (i.name, i.registeredAt, i.removedAt);
    }

    // ---------- 자격 ----------

    function credentialDigest(Credential calldata c) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(CREDENTIAL_TYPEHASH, c.holder, c.caseId, c.role, c.validUntil)));
    }

    function revokeCredential(Credential calldata c) external {
        if (!_isActiveIssuer(msg.sender)) revert CustodyErrors.NotRegisteredIssuer();
        bytes32 digest = credentialDigest(c);
        // 다른 발급자가 호출해도 (호출자, 다이제스트) 칸에만 기록되므로 남의 자격에는 영향이 없다.
        if (_issuerRevokedAt[msg.sender][digest] != 0) revert CustodyErrors.AlreadyRevoked();
        uint64 nowTs = uint64(block.timestamp);
        _issuerRevokedAt[msg.sender][digest] = nowTs;
        emit CredentialRevoked(digest, msg.sender, msg.sender, nowTs);
    }

    function revokeOwnCredential(Credential calldata c) external {
        if (c.holder != msg.sender) revert CustodyErrors.NotCredentialHolder();
        bytes32 digest = credentialDigest(c);
        if (_holderRevokedAt[digest] != 0) revert CustodyErrors.AlreadyRevoked();
        uint64 nowTs = uint64(block.timestamp);
        _holderRevokedAt[digest] = nowTs;
        emit CredentialRevoked(digest, address(0), msg.sender, nowTs);
    }

    /// 폐기 시각. 발급자 폐기와 본인 폐기 중 이른 것. 없으면 0.
    function revokedAt(address issuer, bytes32 digest) public view returns (uint64) {
        uint64 a = _issuerRevokedAt[issuer][digest];
        uint64 b = _holderRevokedAt[digest];
        if (a == 0) return b;
        if (b == 0) return a;
        return a < b ? a : b;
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
        (bytes32 credDigest, address issuer) = _verifyCredential(cred, sig, cred.caseId, msg.sender);

        id = evidenceId(fileHash, cred.caseId);
        if (evidences[id].custodian != address(0)) revert CustodyErrors.AlreadyRegistered();

        (address witnessAddr, bytes32 witnessDigest, address witnessIssuer) =
            _verifyWitness(witness, fileHash, cred.caseId, acquiredAt);

        Evidence storage e = evidences[id];
        e.fileHash = fileHash;
        e.caseId = cred.caseId;
        e.custodian = msg.sender;

        emit EvidenceRegistered(
            id,
            cred.caseId,
            msg.sender,
            fileHash,
            acquiredAt,
            tool,
            target,
            credDigest,
            issuer,
            witnessAddr,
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
        Evidence storage e = evidences[id];
        if (e.custodian != msg.sender) revert CustodyErrors.NotCustodian();
        if (e.pendingTo != address(0)) revert CustodyErrors.TransferPending();
        if (to == address(0) || to == msg.sender) revert CustodyErrors.InvalidRecipient();
        (bytes32 credDigest, address issuer) = _verifyCredential(cred, sig, e.caseId, msg.sender);

        e.pendingTo = to;
        e.nonce = nonce;
        e.commitment = commitment;
        e.requestedAt = uint64(block.timestamp);

        emit TransferRequested(id, msg.sender, to, nonce, commitment, e.seq, credDigest, issuer);
    }

    function cancelTransfer(bytes32 id) external {
        Evidence storage e = evidences[id];
        if (e.custodian != msg.sender) revert CustodyErrors.NotCustodian();
        if (e.pendingTo == address(0)) revert CustodyErrors.NoPendingTransfer();
        address to = e.pendingTo;
        _clearPending(e);
        emit TransferCancelled(id, msg.sender, to, e.seq);
    }

    function acceptTransfer(bytes32 id, bytes32 proof, Credential calldata cred, bytes calldata sig) external {
        Evidence storage e = evidences[id];
        if (e.pendingTo == address(0) || e.pendingTo != msg.sender) revert CustodyErrors.NotRecipient();
        (bytes32 credDigest, address issuer) = _verifyCredential(cred, sig, e.caseId, msg.sender);
        if (keccak256(abi.encodePacked(proof)) != e.commitment) revert CustodyErrors.PossessionProofMismatch();

        address from = e.custodian;
        e.custodian = msg.sender;
        _clearPending(e);
        e.seq += 1;

        emit TransferCompleted(id, from, msg.sender, e.seq, credDigest, issuer);
    }

    // ---------- 보고서 ----------

    function attachReport(bytes32 id, bytes32 reportHash, Credential calldata cred, bytes calldata sig) external {
        Evidence storage e = evidences[id];
        if (e.custodian != msg.sender) revert CustodyErrors.NotCustodian();
        (bytes32 credDigest, address issuer) = _verifyCredential(cred, sig, e.caseId, msg.sender);
        emit ReportAttached(id, reportHash, msg.sender, credDigest, issuer);
    }

    // ---------- 내부 ----------

    function _isActiveIssuer(address a) internal view returns (bool) {
        Issuer storage i = _issuers[a];
        return i.registeredAt != 0 && i.removedAt == 0;
    }

    function _verifyCredential(
        Credential calldata c,
        bytes calldata sig,
        bytes32 expectedCase,
        address expectedHolder
    ) internal view returns (bytes32 digest, address issuer) {
        digest = credentialDigest(c);
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, sig);
        if (err != ECDSA.RecoverError.NoError || !_isActiveIssuer(recovered)) {
            revert CustodyErrors.NotRegisteredIssuer();
        }
        if (c.holder != expectedHolder) revert CustodyErrors.NotCredentialHolder();
        if (c.caseId != expectedCase) revert CustodyErrors.WrongCase();
        if (block.timestamp > c.validUntil) revert CustodyErrors.CredentialExpired();
        if (revokedAt(recovered, digest) != 0) revert CustodyErrors.CredentialRevoked();
        issuer = recovered;
    }

    function _verifyWitness(Witness calldata w, bytes32 fileHash, bytes32 caseId, uint64 acquiredAt)
        internal
        view
        returns (address witnessAddr, bytes32 witnessDigest, address witnessIssuer)
    {
        if (w.signature.length == 0) return (address(0), bytes32(0), address(0));

        bytes32 acqDigest =
            _hashTypedDataV4(keccak256(abi.encode(ACQUISITION_TYPEHASH, fileHash, caseId, msg.sender, acquiredAt)));
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(acqDigest, w.signature);
        if (err != ECDSA.RecoverError.NoError) revert CustodyErrors.InvalidWitnessSignature();
        if (recovered == msg.sender) revert CustodyErrors.WitnessIsCollector();

        (witnessDigest, witnessIssuer) = _verifyCredential(w.cred, w.credSignature, caseId, recovered);
        witnessAddr = recovered;
    }

    function _clearPending(Evidence storage e) private {
        e.pendingTo = address(0);
        e.nonce = bytes32(0);
        e.commitment = bytes32(0);
        e.requestedAt = 0;
    }
}
