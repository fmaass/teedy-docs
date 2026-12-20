package com.sismics.docs.core.model.jpa;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Date;

/**
 * The credential of one signed-in device. When it expires follows from its dates, see
 * {@link com.sismics.docs.core.util.DeviceTokenUtil}.
 */
@Entity
@Table(name = "T_DEVICE_TOKEN")
public class DeviceToken {
    @Id
    @Column(name = "DTK_ID_C", length = 36)
    private String id;

    @Column(name = "DTK_IDUSER_C", nullable = false, length = 36)
    private String userId;

    /** Name of the device, for display. */
    @Column(name = "DTK_NAME_C", nullable = false, length = 100)
    private String name;

    @Column(name = "DTK_PLATFORM_C", nullable = false, length = 20)
    private String platform;

    /** SHA-256 of the token, in hex. The token itself is never stored. */
    @Column(name = "DTK_TOKENHASH_C", nullable = false, length = 100)
    private String tokenHash;

    /** First characters of the token, for display. */
    @Column(name = "DTK_PREFIX_C", nullable = false, length = 20)
    private String prefix;

    /** When the user signed in to issue this token. */
    @Column(name = "DTK_SIGNINDATE_D", nullable = false)
    private Date signInDate;

    @Column(name = "DTK_CREATEDATE_D", nullable = false)
    private Date createDate;

    @Column(name = "DTK_LASTUSEDDATE_D")
    private Date lastUsedDate;

    @Column(name = "DTK_DELETEDATE_D")
    private Date deleteDate;

    /** Credential epoch of the user at the sign-in. The token is valid only while the user's is the same. */
    @Column(name = "DTK_CREDENTIALEPOCH_N", nullable = false, updatable = false)
    private Long credentialEpoch;

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }

    public String getName() { return name; }
    public void setName(String name) { this.name = name; }

    public String getPlatform() { return platform; }
    public void setPlatform(String platform) { this.platform = platform; }

    public String getTokenHash() { return tokenHash; }
    public void setTokenHash(String tokenHash) { this.tokenHash = tokenHash; }

    public String getPrefix() { return prefix; }
    public void setPrefix(String prefix) { this.prefix = prefix; }

    public Date getSignInDate() { return signInDate; }
    public void setSignInDate(Date signInDate) { this.signInDate = signInDate; }

    public Date getCreateDate() { return createDate; }
    public void setCreateDate(Date createDate) { this.createDate = createDate; }

    public Date getLastUsedDate() { return lastUsedDate; }
    public void setLastUsedDate(Date lastUsedDate) { this.lastUsedDate = lastUsedDate; }

    public Date getDeleteDate() { return deleteDate; }
    public void setDeleteDate(Date deleteDate) { this.deleteDate = deleteDate; }

    public Long getCredentialEpoch() { return credentialEpoch; }
    public void setCredentialEpoch(Long credentialEpoch) { this.credentialEpoch = credentialEpoch; }
}
