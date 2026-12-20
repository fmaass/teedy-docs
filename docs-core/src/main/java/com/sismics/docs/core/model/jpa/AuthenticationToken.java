package com.sismics.docs.core.model.jpa;

import java.util.Date;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import com.google.common.base.MoreObjects;

/**
 * Authentication token entity.
 * 
 * @author jtremeaux
 */
@Entity
@Table(name = "T_AUTHENTICATION_TOKEN")
public class AuthenticationToken {
    /**
     * Token.
     */
    @Id
    @Column(name = "AUT_ID_C", length = 36)
    private String id;

    /**
     * User ID.
     */
    @Column(name = "AUT_IDUSER_C", nullable = false, length = 36)
    private String userId;
    
    /**
     * Login IP.
     */
    @Column(name = "AUT_IP_C", nullable = true, length = 45)
    private String ip;
    
    /**
     * Login user agent.
     */
    @Column(name = "AUT_UA_C", nullable = true, length = 1000)
    private String userAgent;
    
    /**
     * Remember the user next time (long lasted session).
     */
    @Column(name = "AUT_LONGLASTED_B", nullable = false)
    private boolean longLasted;
    
    /**
     * Token creation date.
     */
    @Column(name = "AUT_CREATIONDATE_D", nullable = false)
    private Date creationDate;

    /**
     * When the user signed in. A renewed or rotated session keeps it. Null for a session from before this
     * date was stored; see {@link #getSignInDateOrCreationDate()}.
     */
    @Column(name = "AUT_SIGNINDATE_D")
    private Date signInDate;

    /**
     * Last connection date using this token.
     */
    @Column(name = "AUT_LASTCONNECTIONDATE_D")
    private Date lastConnectionDate;

    /**
     * Raw OIDC ID token (stored for RP-Initiated Logout).
     */
    @Column(name = "AUT_OIDC_IDTOKEN_C", length = 4000)
    private String oidcIdToken;

    /**
     * Credential epoch stamped at mint: the authorizing user's credential epoch at the moment this token
     * was issued (the proof-time epoch), never a later re-read. The token authenticates only while this
     * stamp still equals the user's current epoch, so a credential-epoch bump revokes it. Nullable in the
     * object model solely so a malformed/legacy row carrying no stamp is representable and fails closed at
     * validation; every production mint stamps it and the column is NOT NULL.
     */
    @Column(name = "AUT_CREDENTIALEPOCH_N", nullable = false, updatable = false)
    private Long credentialEpoch;

    public String getId() {
        return id;
    }

    public AuthenticationToken setId(String id) {
        this.id = id;
        return this;
    }

    public String getUserId() {
        return userId;
    }

    public AuthenticationToken setUserId(String userId) {
        this.userId = userId;
        return this;
    }

    public boolean isLongLasted() {
        return longLasted;
    }

    public AuthenticationToken setLongLasted(boolean longLasted) {
        this.longLasted = longLasted;
        return this;
    }
    
    public String getIp() {
        return ip;
    }

    public AuthenticationToken setIp(String ip) {
        this.ip = ip;
        return this;
    }

    public String getUserAgent() {
        return userAgent;
    }

    public AuthenticationToken setUserAgent(String userAgent) {
        this.userAgent = userAgent;
        return this;
    }

    public Date getCreationDate() {
        return creationDate;
    }

    public AuthenticationToken setCreationDate(Date creationDate) {
        this.creationDate = creationDate;
        return this;
    }

    public Date getSignInDate() {
        return signInDate;
    }

    public AuthenticationToken setSignInDate(Date signInDate) {
        this.signInDate = signInDate;
        return this;
    }

    public Date getSignInDateOrCreationDate() {
        return signInDate == null ? creationDate : signInDate;
    }

    public Date getLastConnectionDate() {
        return lastConnectionDate;
    }

    public AuthenticationToken setLastConnectionDate(Date lastConnectionDate) {
        this.lastConnectionDate = lastConnectionDate;
        return this;
    }

    public String getOidcIdToken() {
        return oidcIdToken;
    }

    public AuthenticationToken setOidcIdToken(String oidcIdToken) {
        this.oidcIdToken = oidcIdToken;
        return this;
    }

    public Long getCredentialEpoch() {
        return credentialEpoch;
    }

    public AuthenticationToken setCredentialEpoch(Long credentialEpoch) {
        this.credentialEpoch = credentialEpoch;
        return this;
    }

    @Override
    public String toString() {
        return MoreObjects.toStringHelper(this)
                .add("id", "**hidden**")
                .add("userId", userId)
                .add("ip", ip)
                .add("userAgent", userAgent)
                .add("longLasted", longLasted)
                .toString();
    }
}