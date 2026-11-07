import sys
from comparison import database as _impl

sys.modules[__name__] = _impl
