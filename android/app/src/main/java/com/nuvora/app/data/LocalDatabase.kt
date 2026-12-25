package com.nuvora.app.data

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.ColumnInfo
import androidx.room.Insert
import androidx.room.migration.Migration
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "native_messages")
data class NativeMessageEntity(
    @PrimaryKey val id: String,
    val accountId: String,
    val conversationId: String,
    val senderId: String,
    val bodyCiphertext: String,
    val createdAt: Long,
    val direction: String,
    val status: String,
    val envelopeJson: String?,
    @ColumnInfo(defaultValue = "'direct'") val conversationType: String = "direct",
)

@Entity(tableName = "native_contacts", primaryKeys = ["accountId", "id"])
data class NativeContactEntity(
    val accountId: String,
    val id: String,
    val username: String,
    val nickname: String,
    val photoUrl: String?,
    val publicKey: String?,
    val trustedPublicKeyFingerprint: String?,
    val online: Boolean?,
    val lastSeenAt: String?,
)

@Dao
interface NativeDao {
    @Query(
        "SELECT * FROM native_messages " +
            "WHERE accountId = :accountId AND conversationId = :conversationId ORDER BY createdAt",
    )
    fun observeMessages(accountId: String, conversationId: String): Flow<List<NativeMessageEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun saveMessage(message: NativeMessageEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun saveContact(contact: NativeContactEntity)

    @Query("SELECT * FROM native_contacts WHERE accountId = :accountId AND id = :id LIMIT 1")
    suspend fun contact(accountId: String, id: String): NativeContactEntity?

    @Query("SELECT * FROM native_contacts WHERE accountId = :accountId ORDER BY nickname")
    suspend fun contacts(accountId: String): List<NativeContactEntity>

    @Query(
        "SELECT conversationId FROM native_messages WHERE accountId = :accountId " +
            "GROUP BY conversationId ORDER BY MAX(createdAt) DESC",
    )
    suspend fun cachedConversationIds(accountId: String): List<String>

    @Query(
        "SELECT * FROM native_messages " +
            "WHERE accountId = :accountId AND direction = 'outgoing' AND status = 'queued' " +
            "ORDER BY createdAt LIMIT 100",
    )
    suspend fun queuedMessages(accountId: String): List<NativeMessageEntity>

    @Query("UPDATE native_messages SET status = :status WHERE accountId = :accountId AND id = :id")
    suspend fun updateStatus(accountId: String, id: String, status: String)

    @Query(
        "SELECT * FROM native_messages " +
            "WHERE accountId = :accountId AND conversationId = :conversationId " +
            "AND direction = 'incoming' AND status != 'read'",
    )
    suspend fun unreadMessages(accountId: String, conversationId: String): List<NativeMessageEntity>
}

@Database(
    entities = [NativeMessageEntity::class, NativeContactEntity::class],
    version = 3,
    exportSchema = false,
)
abstract class NuvoraDatabase : RoomDatabase() {
    abstract fun nativeDao(): NativeDao

    companion object {
        @Volatile
        private var instance: NuvoraDatabase? = null

        fun get(context: Context): NuvoraDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    NuvoraDatabase::class.java,
                    "nuvora-native.db",
                )
                    .addMigrations(MIGRATION_1_2)
                    .addMigrations(MIGRATION_2_3)
                    .build()
                    .also { instance = it }
            }

        private val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL(
                    "ALTER TABLE native_contacts ADD COLUMN trustedPublicKeyFingerprint TEXT",
                )
            }

            private val MIGRATION_2_3 = object : Migration(2, 3) {
                override fun migrate(database: SupportSQLiteDatabase) {
                    database.execSQL(
                        "ALTER TABLE native_messages ADD COLUMN conversationType TEXT NOT NULL DEFAULT 'direct'",
                    )
                }
            }
        }
    }
}
