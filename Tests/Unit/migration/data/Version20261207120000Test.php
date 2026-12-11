<?php

namespace Mollie\Payment\Tests\Unit\migration\data;

use Doctrine\DBAL\DriverManager;
use Doctrine\DBAL\Schema\Schema;
use Mollie\Payment\Application\Model\ExpressSession;
use Mollie\Payment\Migrations\Version20261207120000;
use OxidEsales\TestingLibrary\UnitTestCase;
use Psr\Log\NullLogger;

require_once __DIR__ . '/../../../../migration/data/Version20261207120000.php'; // migrations are loaded by path, not by the autoloader

class Version20261207120000Test extends UnitTestCase
{
    /**
     * @param  Schema $oSchema
     * @return array
     */
    protected function runMigration(Schema $oSchema)
    {
        // separate in-memory DB, so the migration can't use the shop DB through the OXID framework
        $oConnection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);

        $oMigration = new Version20261207120000($oConnection, new NullLogger());
        $oMigration->up($oSchema);

        $aStatements = [];
        foreach ($oMigration->getSql() as $oQuery) {
            $aStatements[] = $oQuery->getStatement();
        }
        return $aStatements;
    }

    public function testUpCreatesExpressSessionTable()
    {
        $this->assertSame([ExpressSession::getTableCreateQuery()], $this->runMigration(new Schema()));
    }

    public function testUpTableAlreadyExists()
    {
        $oSchema = new Schema();
        $oSchema->createTable(ExpressSession::$sTableName);

        $this->assertSame([], $this->runMigration($oSchema));
    }
}
